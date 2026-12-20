import { homedir } from 'node:os';
import { join } from 'node:path';

/** `~/.chatroom/daemon/<machineId>/ai-gateway`. */
// fallow-ignore-next-line unused-export
export function aiGatewayDir(machineId: string, homeDir: string = homedir()): string {
  return join(homeDir, '.chatroom', 'daemon', machineId, 'ai-gateway');
}

/** `~/.chatroom/daemon/<machineId>/ai-gateway/config.json`. */
export function aiGatewayConfigPath(machineId: string, homeDir: string = homedir()): string {
  return join(aiGatewayDir(machineId, homeDir), 'config.json');
}

/** `~/.chatroom/daemon/<machineId>/ai-gateway.token`. */
export function aiGatewayTokenPath(machineId: string, homeDir: string = homedir()): string {
  return join(homeDir, '.chatroom', 'daemon', machineId, 'ai-gateway.token');
}

/** `~/.chatroom/daemon/<machineId>/ai-gateway/pi-models.json`. */
export function aiGatewayPiModelsPath(machineId: string, homeDir: string = homedir()): string {
  return join(aiGatewayDir(machineId, homeDir), 'pi-models.json');
}

/** `~/.chatroom/daemon/<machineId>/ai-gateway/deepseek-gateway.patch.yml`. */
// fallow-ignore-next-line unused-export
export function aiGatewayDeepseekPatchPath(machineId: string, homeDir: string = homedir()): string {
  return join(aiGatewayDir(machineId, homeDir), 'deepseek-gateway.patch.yml');
}
