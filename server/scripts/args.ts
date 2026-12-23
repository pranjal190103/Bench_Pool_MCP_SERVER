/**
 * Script options as plain words, so "npm run import file.csv check" works in every shell.
 *
 * PowerShell drops the "--" in "npm run import -- file.csv --check", and npm
 * then keeps --check for itself. It leaves a note in the environment, which is
 * read here, so a check never turns into a real run.
 */
export function scriptArgs(options: string[]): { flags: Set<string>; rest: string[] } {
  const flags = new Set<string>();
  const rest: string[] = [];
  for (const a of process.argv.slice(2)) {
    const word = a.replace(/^--/, "");
    if (options.includes(word)) flags.add(word);
    else if (a.startsWith("--")) throw new Error(`Unknown option: ${a}`);
    else rest.push(a);
  }
  for (const o of options) if (process.env[`npm_config_${o}`]) flags.add(o);
  return { flags, rest };
}
