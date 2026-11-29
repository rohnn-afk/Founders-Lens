// Executable boundary; shared composition owns admission and resource lifecycle.
import { runGenerationProcess } from '../../../scripts/runtime/local-generation-runtime.mjs';

await runGenerationProcess('dispatcher');
