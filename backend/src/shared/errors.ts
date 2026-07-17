export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

export function errorPayload(error: unknown) {
  if (error instanceof AppError) {
    return {
      statusCode: error.statusCode,
      body: { success: false, code: error.code, message: error.message, details: error.details }
    };
  }
  return {
    statusCode: 500,
    body: { success: false, code: "INTERNAL_ERROR", message: "服务暂时不可用，请稍后重试。", details: {} }
  };
}
