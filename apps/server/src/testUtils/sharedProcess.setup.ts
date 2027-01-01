// The provider modules import each other in a circle, so the list of built-in drivers keeps an
// empty entry when a file enters that circle from the wrong side. Files that share a process share
// the result. Entering it here first, as the server does, gives every file the complete list.
import "../provider/builtInDrivers.ts";

// First use of the Claude SDK installs Zod's global registries and sets a process variable.
// Initialize it once before the shared worker snapshots globals, independent of test order.
import "@anthropic-ai/claude-agent-sdk";
