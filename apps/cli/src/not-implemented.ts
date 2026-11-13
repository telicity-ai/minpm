export function notImplemented(command: string): void {
  console.error(`minpm ${command}: not implemented yet`);
  process.exitCode = 1;
}
