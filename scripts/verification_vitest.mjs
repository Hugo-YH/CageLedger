// Vitest's human summary counts filtered-out siblings as skipped. Preserve
// structured locations so a real skip at a requested location cannot pass.
export default class VerificationReporter {
  onTestRunEnd(modules, errors, reason) {
    const pattern = process.argv.indexOf("--testNamePattern");
    const filtered = [];
    if (pattern !== -1) {
      const match = new RegExp(process.argv[pattern + 1]);
      for (const file of modules)
        for (const test of file.children.allTests()) if (!match.test(test.fullName)) filtered.push(test.id);
    }
    const files = modules.map((module) => ({
      file: module.relativeModuleId,
      cases: [...module.children.allTests()].map((test) => [
        test.id,
        test.location?.line,
        test.result().state,
        test.result().errors?.length || 0,
      ]),
    }));
    console.log("CAGELEDGER_VITEST " + JSON.stringify({ files, filtered, errors: errors.length, reason }));
  }
}
