/// <reference path="./.sst/platform/config.d.ts" />

export default $config({
  app(stageInput) {
    const isLiveStage = stageInput?.stage === "production";
    return {
      name: "eebra",
      home: "aws",
      // Keep real data if the production stack is ever removed
      removal: isLiveStage ? "retain" : "remove",
      protect: isLiveStage,
      providers: { aws: { region: "ap-southeast-2" } },
    };
  },
  async run() {
    // Table and user pool arrive in steps 2 and 3
  },
});