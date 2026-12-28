// Tells the user what the C# extension needs for diagnostics of closed files.
// Pure: the vscode side reads the two settings and passes them in.

export interface BackgroundAnalysis {
  /** `dotnet.backgroundAnalysis.analyzerDiagnosticsScope`; undefined when the C# extension is not installed. */
  analyzer?: string;
  /** `dotnet.backgroundAnalysis.compilerDiagnosticsScope`; undefined when the C# extension is not installed. */
  compiler?: string;
}

/**
 * A message when the C# extension only analyzes open files, so errors in a file
 * the agent edited (and nobody opened) would never be reported. Nothing to say
 * when the extension isn't there, or when both scopes cover the whole solution.
 */
export function backgroundAnalysisAdvice(s: BackgroundAnalysis): string | undefined {
  if (s.analyzer === undefined && s.compiler === undefined) {
    return undefined;
  }
  if (s.analyzer === "fullSolution" && s.compiler === "fullSolution") {
    return undefined;
  }
  return (
    "Kiro Chat sends editor diagnostics for files the agent edits, but the C# extension only analyzes open files. " +
    "To include closed files, set dotnet.backgroundAnalysis.analyzerDiagnosticsScope and " +
    "dotnet.backgroundAnalysis.compilerDiagnosticsScope to fullSolution."
  );
}
