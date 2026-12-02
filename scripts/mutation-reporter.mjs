export default async function* mutationReporter(stream) {
  // Earlier Node 22 builds expose test outcomes, without a cumulative summary event.
  const outcomes = { tests: 0, passed: 0, failed: 0, cancelled: 0 };
  let counts;
  let timedOut = false;
  let runnerFailed = false;
  for await (const { type, data } of stream) {
    if (type === "test:summary" && !data.file) counts = data.counts;
    if (type !== "test:pass" && type !== "test:fail") continue;
    const error = data.details.error;
    timedOut ||= error?.failureType === "testTimeoutFailure";
    runnerFailed ||= data.name === data.file && Boolean(error && Object.hasOwn(error, "exitCode"));
    if (data.details.type === "suite") continue;
    outcomes.tests++;
    if (data.skip || data.todo) continue;
    if (type === "test:pass") outcomes.passed++;
    else if (["cancelledByParent", "testAborted", "testTimeoutFailure"].includes(error?.failureType)) outcomes.cancelled++;
    else outcomes.failed++;
  }
  yield JSON.stringify({ counts: counts ?? outcomes, timedOut, runnerFailed });
}
