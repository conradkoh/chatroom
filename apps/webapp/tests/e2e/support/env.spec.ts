import fs from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  E2E_URL_DOC_PATH,
  getConvexUrl,
  getWebappBaseUrl,
  getWebappPort,
  parseEnvContent,
  resolveConvexUrl,
  resolveLocalDeployment,
} from './env';

const HOSTED_URL = 'https://wonderful-raven-192.convex.cloud';
const LOCAL_URL = 'http://127.0.0.1:3210';
const LOCAL_BACKEND_ENV = [
  'CONVEX_DEPLOYMENT=local:local-chatroom # team: local',
  `VITE_CONVEX_URL=${LOCAL_URL}`,
].join('\n');
const LOCAL_CONFIG = JSON.stringify({ ports: { cloud: 3210 } });

describe('parseEnvContent', () => {
  it('parses simple key=value', () => {
    expect(parseEnvContent('PORT=3001\n')).toEqual({ PORT: '3001' });
  });

  it('strips double-quoted values', () => {
    expect(parseEnvContent('PORT="3001"\n')).toEqual({ PORT: '3001' });
  });

  it('handles export prefix', () => {
    expect(parseEnvContent('export PORT=3001\n')).toEqual({ PORT: '3001' });
  });

  it('strips an inline comment from an unquoted value', () => {
    expect(parseEnvContent('CONVEX_DEPLOYMENT=local:dev # team: local\n')).toEqual({
      CONVEX_DEPLOYMENT: 'local:dev',
    });
  });
});

describe('getWebappPort', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('prefers process.env.PORT when set', () => {
    vi.stubEnv('PORT', '4000');
    expect(getWebappPort()).toBe('4000');
  });

  it('falls back to 3000 when PORT is empty in env and file', () => {
    vi.stubEnv('PORT', '');
    vi.spyOn(fs, 'readFileSync').mockReturnValue('PORT=\n');
    expect(getWebappPort()).toBe('3000');
  });

  it('falls back to 3000 when PORT is whitespace in env and file', () => {
    vi.stubEnv('PORT', '   ');
    vi.spyOn(fs, 'readFileSync').mockReturnValue('PORT=   \n');
    expect(getWebappPort()).toBe('3000');
  });
});

describe('getWebappBaseUrl', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('returns localhost URL with resolved port', () => {
    vi.stubEnv('PORT', '3001');
    expect(getWebappBaseUrl()).toBe('http://localhost:3001');
  });
});

describe('getConvexUrl', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('prefers process.env.NEXT_PUBLIC_CONVEX_URL when set', () => {
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://example.convex.cloud');
    expect(getConvexUrl()).toBe('https://example.convex.cloud');
  });
});

describe('resolveLocalDeployment', () => {
  it('returns the recorded local URL when the backend target is local', () => {
    expect(
      resolveLocalDeployment({
        processEnv: {},
        backendEnvText: LOCAL_BACKEND_ENV,
        localConfigText: LOCAL_CONFIG,
      })
    ).toEqual({ url: LOCAL_URL });
  });

  it('returns undefined when the backend target is hosted', () => {
    expect(
      resolveLocalDeployment({
        processEnv: {},
        backendEnvText: 'CONVEX_DEPLOYMENT=dev:example\n',
        localConfigText: LOCAL_CONFIG,
      })
    ).toBeUndefined();
  });

  it('lets CONVEX_DEPLOYMENT in the process environment override the backend file', () => {
    expect(
      resolveLocalDeployment({
        processEnv: { CONVEX_DEPLOYMENT: 'dev:example' },
        backendEnvText: LOCAL_BACKEND_ENV,
        localConfigText: LOCAL_CONFIG,
      })
    ).toBeUndefined();
  });

  it('reports a local target with no URL when the port is not recorded yet', () => {
    expect(
      resolveLocalDeployment({
        processEnv: {},
        backendEnvText: 'CONVEX_DEPLOYMENT=local:local-chatroom\n',
        localConfigText: undefined,
      })
    ).toEqual({});
  });

  it('uses the backend loopback URL when the port is not recorded yet', () => {
    expect(
      resolveLocalDeployment({
        processEnv: {},
        backendEnvText: LOCAL_BACKEND_ENV,
        localConfigText: undefined,
      })
    ).toEqual({ url: LOCAL_URL });
  });

  it('reports a local target with no URL when the backend URL is hosted', () => {
    expect(
      resolveLocalDeployment({
        processEnv: {},
        backendEnvText:
          'CONVEX_DEPLOYMENT=local:local-chatroom\nVITE_CONVEX_URL=https://example.convex.cloud\n',
        localConfigText: undefined,
      })
    ).toEqual({});
  });
});

describe('resolveConvexUrl', () => {
  const hostedEnv = `NEXT_PUBLIC_CONVEX_URL=${HOSTED_URL}\n`;
  const localDeployment = {
    backendEnvText: LOCAL_BACKEND_ENV,
    localConfigText: LOCAL_CONFIG,
  };

  it('fails with the override and the doc path when a hosted .env.local meets a local deployment', () => {
    const resolve = () =>
      resolveConvexUrl({
        processEnv: {},
        webappEnvText: hostedEnv,
        ...localDeployment,
      });

    expect(resolve).toThrow(`E2E seeding would reach ${HOSTED_URL}`);
    expect(resolve).toThrow(`NEXT_PUBLIC_CONVEX_URL=${LOCAL_URL} pnpm e2e`);
    expect(resolve).toThrow(E2E_URL_DOC_PATH);
  });

  it('lets the process environment override win over a hosted .env.local', () => {
    expect(
      resolveConvexUrl({
        processEnv: { NEXT_PUBLIC_CONVEX_URL: LOCAL_URL },
        webappEnvText: hostedEnv,
        ...localDeployment,
      })
    ).toBe(LOCAL_URL);
  });

  it('accepts .env.local when it matches the recorded local URL exactly', () => {
    expect(
      resolveConvexUrl({
        processEnv: {},
        webappEnvText: `NEXT_PUBLIC_CONVEX_URL=${LOCAL_URL}\n`,
        ...localDeployment,
      })
    ).toBe(LOCAL_URL);
  });

  it('accepts .env.local when it addresses the same local deployment through another loopback host', () => {
    expect(
      resolveConvexUrl({
        processEnv: {},
        webappEnvText: 'NEXT_PUBLIC_CONVEX_URL=http://localhost:3210\n',
        ...localDeployment,
      })
    ).toBe('http://localhost:3210');
  });

  it('fails with the doc path when the local port is not recorded yet', () => {
    const resolve = () =>
      resolveConvexUrl({
        processEnv: {},
        webappEnvText: hostedEnv,
        backendEnvText: 'CONVEX_DEPLOYMENT=local:local-chatroom\n',
        localConfigText: undefined,
      });

    expect(resolve).toThrow('starts a local Convex deployment');
    expect(resolve).toThrow('NEXT_PUBLIC_CONVEX_URL=<url> pnpm e2e');
    expect(resolve).toThrow(E2E_URL_DOC_PATH);
  });

  it('names the local override and the doc path when the value is missing', () => {
    const resolve = () =>
      resolveConvexUrl({
        processEnv: {},
        webappEnvText: '',
        ...localDeployment,
      });

    expect(resolve).toThrow('NEXT_PUBLIC_CONVEX_URL is not set');
    expect(resolve).toThrow(`NEXT_PUBLIC_CONVEX_URL=${LOCAL_URL} pnpm e2e`);
    expect(resolve).toThrow(E2E_URL_DOC_PATH);
  });
});
