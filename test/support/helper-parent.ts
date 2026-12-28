/*
 * A stand-in for the server: starts the approval helper, reports what it said and stays until it is killed, as a
 * client that ends the server after an answer does.
 */
import { startHelper } from '../../src/mcp/helper.js';

const [entry = '', request = '{}'] = process.argv.slice(2);
const started = await startHelper(entry, JSON.parse(request));
process.stdout.write(`${JSON.stringify(started)}\n`);
setInterval(() => undefined, 1000);
