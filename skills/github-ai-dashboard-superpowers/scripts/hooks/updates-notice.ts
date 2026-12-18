// Internal reader used by updates wait.
import { takeUpdates } from './questions.ts';
const [dir, terminalId] = process.argv.slice(2);
if (dir && terminalId) process.stdout.write(takeUpdates({ dir, terminalId }));
