import { FormState } from '../src/lib/types';

export const XSS_NAME = '<img src=x onerror=alert(1)>.py';

export function formState(overrides: Partial<FormState> = {}): FormState {
  return {
    prompt: '',
    contexts: [],
    backend: 'langgraph',
    model: 'phi4-mini:3.8b',
    temperature: 0.1,
    mode: 'assistant',
    showHistory: true,
    tipsVisible: true,
    ...overrides,
  };
}
