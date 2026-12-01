import { ApiClientError, apiClient } from './apiClient';

export interface CepAddressData {
  cep: string;
  street: string;
  neighborhood: string;
  city: string;
  state: string;
  source: 'viacep' | 'brasilapi' | 'opencep';
}

export type CepLookupResult =
  | { status: 'success'; data: CepAddressData }
  | { status: 'not_found'; message: string }
  | { status: 'error'; message: string };

const CEP_NOT_FOUND_MESSAGE =
  'CEP não encontrado. Verifique os dígitos informados ou preencha o endereço manualmente.';
const CEP_CONNECTION_ERROR_MESSAGE =
  'Não foi possível consultar o CEP no momento. Você pode preencher o endereço manualmente.';

export const VALID_BRAZILIAN_UFS = new Set([
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO',
  'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI',
  'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
]);

const BRAZILIAN_STATE_NAME_TO_UF: Record<string, string> = {
  ACRE: 'AC',
  ALAGOAS: 'AL',
  AMAPA: 'AP',
  AMAZONAS: 'AM',
  BAHIA: 'BA',
  CEARA: 'CE',
  'DISTRITO FEDERAL': 'DF',
  'ESPIRITO SANTO': 'ES',
  GOIAS: 'GO',
  MARANHAO: 'MA',
  'MATO GROSSO': 'MT',
  'MATO GROSSO DO SUL': 'MS',
  'MINAS GERAIS': 'MG',
  PARA: 'PA',
  PARAIBA: 'PB',
  PARANA: 'PR',
  PERNAMBUCO: 'PE',
  PIAUI: 'PI',
  'RIO DE JANEIRO': 'RJ',
  'RIO GRANDE DO NORTE': 'RN',
  'RIO GRANDE DO SUL': 'RS',
  RONDONIA: 'RO',
  RORAIMA: 'RR',
  'SANTA CATARINA': 'SC',
  'SAO PAULO': 'SP',
  SERGIPE: 'SE',
  TOCANTINS: 'TO',
};

export function normalizeBrazilianUf(rawValue: unknown): string {
  const raw = String(rawValue ?? '').trim();
  if (!raw) return '';
  const ascii = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
  const lettersOnly = ascii.replace(/[^A-Z]/g, '');
  if (lettersOnly.length === 2 && VALID_BRAZILIAN_UFS.has(lettersOnly)) {
    return lettersOnly;
  }
  if (lettersOnly.startsWith('BR') && lettersOnly.length === 4) {
    const sub = lettersOnly.slice(2);
    if (VALID_BRAZILIAN_UFS.has(sub)) return sub;
  }
  const normalizedWords = ascii.replace(/\s+/g, ' ').trim();
  if (BRAZILIAN_STATE_NAME_TO_UF[normalizedWords]) {
    return BRAZILIAN_STATE_NAME_TO_UF[normalizedWords];
  }
  return lettersOnly.slice(0, 2);
}

export function sanitizeCepDigits(rawValue: string): string {
  return String(rawValue ?? '')
    .replace(/\D/g, '')
    .slice(0, 8);
}

export function formatCepMask(rawValue: string): string {
  const digits = sanitizeCepDigits(rawValue);
  if (digits.length > 5) {
    return `${digits.slice(0, 5)}-${digits.slice(5)}`;
  }
  return digits;
}

interface ViaCepJsonResponse {
  cep?: string;
  logradouro?: string;
  complemento?: string;
  bairro?: string;
  localidade?: string;
  uf?: string;
  estado?: string;
  erro?: boolean | string;
}

function makeCombinedSignal(
  timeoutMs: number,
  callerSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  callerSignal?.addEventListener('abort', onAbort, { once: true });

  return {
    signal: controller.signal,
    cleanup: () => {
      globalThis.clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onAbort);
    },
  };
}

async function fetchViaCepDirect(
  cepDigits: string,
  callerSignal?: AbortSignal
): Promise<CepLookupResult> {
  const { signal, cleanup } = makeCombinedSignal(7500, callerSignal);

  try {
    const response = await fetch(
      `https://viacep.com.br/ws/${cepDigits}/json/`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      }
    );

    if (!response.ok) {
      return { status: 'error', message: CEP_CONNECTION_ERROR_MESSAGE };
    }

    const rawText = await response.text();
    if (!rawText) {
      return { status: 'error', message: CEP_CONNECTION_ERROR_MESSAGE };
    }

    let data: ViaCepJsonResponse;
    try {
      data = JSON.parse(rawText) as ViaCepJsonResponse;
    } catch {
      return { status: 'error', message: CEP_CONNECTION_ERROR_MESSAGE };
    }

    if (
      data?.erro === true ||
      String(data?.erro ?? '')
        .trim()
        .toLowerCase() === 'true'
    ) {
      return { status: 'not_found', message: CEP_NOT_FOUND_MESSAGE };
    }

    const city = String(data?.localidade ?? '').trim();
    const state = normalizeBrazilianUf(data?.uf || data?.estado);

    if (city && VALID_BRAZILIAN_UFS.has(state)) {
      return {
        status: 'success',
        data: {
          cep: formatCepMask(cepDigits),
          street: String(data?.logradouro ?? '').trim(),
          neighborhood: String(data?.bairro ?? '').trim(),
          city,
          state,
          source: 'viacep',
        },
      };
    }

    return { status: 'error', message: CEP_CONNECTION_ERROR_MESSAGE };
  } catch (err) {
    if (callerSignal?.aborted) {
      throw err instanceof Error ? err : new DOMException('Aborted', 'AbortError');
    }
    return { status: 'error', message: CEP_CONNECTION_ERROR_MESSAGE };
  } finally {
    cleanup();
  }
}

async function fetchOpenCepDirect(
  cepDigits: string,
  callerSignal?: AbortSignal
): Promise<CepLookupResult> {
  const { signal, cleanup } = makeCombinedSignal(5500, callerSignal);

  try {
    const response = await fetch(`https://opencep.com/v1/${cepDigits}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal,
    });

    if (response.status === 404) {
      return { status: 'not_found', message: CEP_NOT_FOUND_MESSAGE };
    }
    if (!response.ok) {
      return { status: 'error', message: CEP_CONNECTION_ERROR_MESSAGE };
    }

    const rawText = await response.text();
    if (!rawText) {
      return { status: 'error', message: CEP_CONNECTION_ERROR_MESSAGE };
    }

    let data: ViaCepJsonResponse & { error?: boolean };
    try {
      data = JSON.parse(rawText) as ViaCepJsonResponse & { error?: boolean };
    } catch {
      return { status: 'error', message: CEP_CONNECTION_ERROR_MESSAGE };
    }

    if (data?.error || data?.erro) {
      return { status: 'not_found', message: CEP_NOT_FOUND_MESSAGE };
    }

    const city = String(data?.localidade ?? '').trim();
    const state = normalizeBrazilianUf(data?.uf || data?.estado);

    if (city && VALID_BRAZILIAN_UFS.has(state)) {
      return {
        status: 'success',
        data: {
          cep: formatCepMask(cepDigits),
          street: String(data?.logradouro ?? '').trim(),
          neighborhood: String(data?.bairro ?? '').trim(),
          city,
          state,
          source: 'opencep',
        },
      };
    }

    return { status: 'error', message: CEP_CONNECTION_ERROR_MESSAGE };
  } catch (err) {
    if (callerSignal?.aborted) {
      throw err instanceof Error ? err : new DOMException('Aborted', 'AbortError');
    }
    return { status: 'error', message: CEP_CONNECTION_ERROR_MESSAGE };
  } finally {
    cleanup();
  }
}

export async function lookupCepByDigits(
  rawCep: string,
  signal?: AbortSignal
): Promise<CepLookupResult> {
  const digits = String(rawCep ?? '').replace(/\D/g, '');
  if (!/^\d{8}$/.test(digits)) {
    return {
      status: 'error',
      message: 'Informe um CEP válido com 8 dígitos.',
    };
  }

  // 1. Consulta direta na API oficial ViaCEP (https://viacep.com.br/ws/CEP/json/)
  const viaCepResult = await fetchViaCepDirect(digits, signal);
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  if (viaCepResult.status === 'success') {
    return viaCepResult;
  }

  // 2. Se ViaCEP retornou { erro: true } (ex.: CEP geral antigo como 15910-000) ou falhou conexão,
  // verifica também a base OpenCEP antes de afirmar que não existe ou recorrer ao servidor.
  const openCepResult = await fetchOpenCepDirect(digits, signal);
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  if (openCepResult.status === 'success') {
    return openCepResult;
  }

  // Se ViaCEP confirmou explicitamente que não existe E OpenCEP também confirmou 404
  if (viaCepResult.status === 'not_found' && openCepResult.status === 'not_found') {
    return viaCepResult;
  }

  // 3. Fallback via rota do servidor (/api/cep/:cep) caso o navegador tenha bloqueado ou falhado
  try {
    const serverRes = await apiClient.lookupCep(digits, signal);
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    if (serverRes?.city && serverRes?.state) {
      return { status: 'success', data: serverRes };
    }
  } catch (err) {
    if (
      signal?.aborted ||
      (err instanceof DOMException && err.name === 'AbortError')
    ) {
      throw err;
    }
    if (
      err instanceof ApiClientError &&
      err.status === 404 &&
      err.code === 'CEP_NOT_FOUND'
    ) {
      return {
        status: 'not_found',
        message: err.message || CEP_NOT_FOUND_MESSAGE,
      };
    }
  }

  if (viaCepResult.status === 'not_found') {
    return viaCepResult;
  }

  return { status: 'error', message: CEP_CONNECTION_ERROR_MESSAGE };
}
