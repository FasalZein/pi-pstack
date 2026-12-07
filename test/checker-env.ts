// The model checker comes from the setup, never from a download: JAVA (an everystate-java, pinned by the repository or
// by Nix) and TLA2TOOLS must be set, as statechart itself requires. Shared by the tests that run the real checker.
export const checkerEnv = (): NodeJS.ProcessEnv => {
  if (!process.env.JAVA || !process.env.TLA2TOOLS)
    throw new Error("Set JAVA (everystate-java, pinned by Nix) and TLA2TOOLS to run the checker tests.");
  return process.env;
};
