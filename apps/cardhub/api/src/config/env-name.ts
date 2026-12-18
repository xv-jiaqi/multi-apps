/**
 * Deploy environment name. deploy/docker-compose.yml passes ENV_NAME through,
 * and prod sets ENV_NAME=prod (deploy/db/README.md, handoff-context.md);
 * staging sets ENV_NAME=staging. This is the only prod check on ENV_NAME.
 */
export function isProdEnvName(value: string | undefined): boolean {
  return value?.trim() === 'prod';
}
