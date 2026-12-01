// Executable boundary; shared composition owns admission and resource lifecycle.
import { runGenerationProcess } from '../../../apps/generation/local-generation-runtime.mjs';

await runGenerationProcess('dispatcher');
