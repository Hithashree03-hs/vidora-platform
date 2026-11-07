const safeDatabaseMessages: Record<string, string> = {
  P1001: "The comment database could not be reached.",
  P1002: "The comment database connection timed out.",
  P2002: "The database rejected a duplicate value while saving the comment.",
  P2003: "The database rejected a missing lesson or user reference while saving the comment.",
  P2010: "The database rejected a comment-related query.",
  P2021: "A required comment database table is missing.",
  P2022: "A required comment database field is missing.",
  P2024: "The comment database connection pool timed out.",
};

export function getSafeCommentServerError(
  error: unknown,
  referenceId: string,
): { message: string; errorCode?: string; referenceId: string } {
  const errorCode = typeof error === "object" && error !== null && "code" in error &&
    typeof error.code === "string" && /^P\d{4}$/u.test(error.code)
    ? error.code
    : undefined;

  if (errorCode && safeDatabaseMessages[errorCode]) {
    return {
      message: `${safeDatabaseMessages[errorCode]} (${errorCode}) Contact support with reference ${referenceId}.`,
      errorCode,
      referenceId,
    };
  }

  return {
    message: `The comment could not be saved because of an unexpected server error. Contact support with reference ${referenceId}.`,
    ...(errorCode ? { errorCode } : {}),
    referenceId,
  };
}
