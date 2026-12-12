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
  FleetRuntimeMachine,
} from './runtime-port.js';
import { FLEET_ID_LABEL, FLEET_MANAGED_LABEL, FLEET_MANAGED_VALUE } from './runtime-port.js';

/** The label pair a scoped fleet container carries. */
export function fakeFleetLabels(fleetId: string): Record<string, string> {
  return { [FLEET_MANAGED_LABEL]: FLEET_MANAGED_VALUE, [FLEET_ID_LABEL]: fleetId };
}

export interface FakeRuntimeOptions {
  imageAvailable?: boolean;
  /** When set, `pull` rejects with this error and leaves the image absent. */
  pullError?: Error;
  /** When false, a successful `pull` leaves the image absent. Defaults to true. */
  pullStoresImage?: boolean;
  /** Override the probe answer. Defaults to reading the mounted credential file. */
  probe?: (
    machine: FleetRuntimeMachine
  ) => Promise<{ stdout: string; stderr: string }> | { stdout: string; stderr: string };
  /** Runs inside `create`, before the machine record is stored. */
  beforeCreate?: (input: CreateContainerInput) => Promise<void>;
  /** Runs inside `start`, before the machine is marked running. */
  beforeStart?: (machine: FleetRuntimeMachine) => Promise<void>;
}

export class FakeContainerRuntime implements ContainerRuntime {
  readonly events: string[] = [];
  readonly pulled: string[] = [];
  readonly machines = new Map<string, FleetRuntimeMachine>();
  readonly createInputs: CreateContainerInput[] = [];
  private available: boolean;
  private next = 0;

  constructor(private readonly options: FakeRuntimeOptions = {}) {
    this.available = options.imageAvailable ?? true;
  }

  seed(machine: FleetRuntimeMachine): void {
    this.machines.set(machine.id, machine);
  }

  async imageExists(): Promise<boolean> {
    return this.available;
  }

  async pull(ref: string): Promise<void> {
    this.events.push('pull');
    this.pulled.push(ref);
    if (this.options.pullError !== undefined) throw this.options.pullError;
    if (this.options.pullStoresImage ?? true) this.available = true;
  }

  async create(input: CreateContainerInput): Promise<{ id: string }> {
    this.events.push('create');
    this.createInputs.push(input);
    if (this.options.beforeCreate) await this.options.beforeCreate(input);
    const id = `machine-${String(this.next++).padStart(4, '0')}`;
    this.machines.set(id, {
      id,
      image: input.image,
      createdAt: new Date().toISOString(),
      status: 'exited',
      labels: {
        'dev.chatroom.fleet.managed': 'true',
        'dev.chatroom.fleet.id': input.fleetId,
      },
      credentialHostPath: input.credential.hostPath,
      authCredentialHostPath: input.authCredential.hostPath,
      ...(input.githubToken === undefined
        ? {}
        : { githubTokenHostPath: input.githubToken.hostPath }),
    });
    return { id };
  }

  async start(id: string): Promise<void> {
    this.events.push('start');
    const machine = this.machines.get(id);
    if (machine === undefined) throw new Error(`no machine ${id}`);
    if (this.options.beforeStart) await this.options.beforeStart(machine);
    this.machines.set(id, { ...machine, status: 'running' });
  }

  async stop(id: string): Promise<void> {
    this.events.push('stop');
    const machine = this.machines.get(id);
    if (machine !== undefined) this.machines.set(id, { ...machine, status: 'exited' });
  }

  async remove(id: string): Promise<void> {
    this.events.push('remove');
    this.machines.delete(id);
  }

  async inspect(id: string): Promise<FleetRuntimeMachine | null> {
    this.events.push('inspect');
    return this.machines.get(id) ?? null;
  }

  async execProbe(id: string): Promise<{ stdout: string; stderr: string }> {
    this.events.push('execProbe');
    const machine = this.machines.get(id);
    if (machine === undefined) throw new Error(`no machine ${id}`);
    if (this.options.probe) return this.options.probe(machine);
    const credential = await fs.readFile(machine.credentialHostPath ?? '', 'utf8');
    return {
      stdout: `${JSON.stringify({ v: 1, credential: credential.trim(), version: '1.0.0', pong: true })}\n`,
      stderr: '',
    };
  }

  async listFleetMachines(fleetId?: string): Promise<FleetRuntimeMachine[]> {
    this.events.push('list');
    const all = [...this.machines.values()];
    return fleetId === undefined
      ? all
      : all.filter((machine) => machine.labels[FLEET_ID_LABEL] === fleetId);
  }
}
