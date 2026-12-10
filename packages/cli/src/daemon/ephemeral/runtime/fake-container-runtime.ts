// fallow-ignore-file unused-file
/**
 * Test double for the container runtime port.
 *
 * Not shipped. Tests inject it through `deps.runtime`; use cases never see
 * Docker. It records call order so the create sequence can be asserted.
 */

import * as fs from 'node:fs/promises';

import type {
  ContainerRuntime,
  CreateContainerInput,
  FleetRuntimeContainer,
} from './runtime-port.js';

export interface FakeRuntimeOptions {
  imageAvailable?: boolean;
  /** Override the probe answer. Defaults to reading the mounted credential file. */
  probe?: (
    container: FleetRuntimeContainer
  ) => Promise<{ stdout: string; stderr: string }> | { stdout: string; stderr: string };
  /** Runs inside `create`, before the container record is stored. */
  beforeCreate?: (input: CreateContainerInput) => Promise<void>;
  /** Runs inside `start`, before the container is marked running. */
  beforeStart?: (container: FleetRuntimeContainer) => Promise<void>;
}

export class FakeContainerRuntime implements ContainerRuntime {
  readonly events: string[] = [];
  readonly containers = new Map<string, FleetRuntimeContainer>();
  readonly createInputs: CreateContainerInput[] = [];
  private next = 0;

  constructor(private readonly options: FakeRuntimeOptions = {}) {}

  seed(container: FleetRuntimeContainer): void {
    this.containers.set(container.id, container);
  }

  async imageExists(): Promise<boolean> {
    return this.options.imageAvailable ?? true;
  }

  async create(input: CreateContainerInput): Promise<{ id: string }> {
    this.events.push('create');
    this.createInputs.push(input);
    if (this.options.beforeCreate) await this.options.beforeCreate(input);
    const id = `container-${String(this.next++).padStart(4, '0')}`;
    this.containers.set(id, {
      id,
      image: input.image,
      createdAt: new Date().toISOString(),
      status: 'exited',
      labels: {
        'dev.chatroom.fleet.managed': 'true',
        'dev.chatroom.fleet.id': input.fleetId,
      },
      credentialHostPath: input.credential.hostPath,
    });
    return { id };
  }

  async start(id: string): Promise<void> {
    this.events.push('start');
    const container = this.containers.get(id);
    if (container === undefined) throw new Error(`no container ${id}`);
    if (this.options.beforeStart) await this.options.beforeStart(container);
    this.containers.set(id, { ...container, status: 'running' });
  }

  async stop(id: string): Promise<void> {
    this.events.push('stop');
    const container = this.containers.get(id);
    if (container !== undefined) this.containers.set(id, { ...container, status: 'exited' });
  }

  async remove(id: string): Promise<void> {
    this.events.push('remove');
    this.containers.delete(id);
  }

  async inspect(id: string): Promise<FleetRuntimeContainer | null> {
    this.events.push('inspect');
    return this.containers.get(id) ?? null;
  }

  async execProbe(id: string): Promise<{ stdout: string; stderr: string }> {
    this.events.push('execProbe');
    const container = this.containers.get(id);
    if (container === undefined) throw new Error(`no container ${id}`);
    if (this.options.probe) return this.options.probe(container);
    const credential = await fs.readFile(container.credentialHostPath ?? '', 'utf8');
    return {
      stdout: `${JSON.stringify({ v: 1, credential: credential.trim(), version: '1.0.0', pong: true })}\n`,
      stderr: '',
    };
  }

  async listFleetContainers(): Promise<FleetRuntimeContainer[]> {
    this.events.push('list');
    return [...this.containers.values()];
  }
}
