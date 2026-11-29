/**
 * An expected failure, safe to show to the caller.
 * Codes: bad_args, unknown_tool, not_found, exists, refused, too_large, failed, log_unavailable
 */
export class ToolError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
  }
}
