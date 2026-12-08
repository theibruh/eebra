/// <reference path="./.sst/platform/config.d.ts" />

export default $config({
  app(stageInput) {
    const isLiveStage = stageInput?.stage === "production";
    return {
      name: "eebra",
      home: "aws",
      removal: isLiveStage ? "retain" : "remove",
      protect: isLiveStage,
      providers: { aws: { region: "ap-southeast-2" } },
    };
  },
  async run() {
    // Single table for all entities (Org, User, Store, Staff, Shift, Roster)
    const eebraVault = new sst.aws.Dynamo("EebraVault", {
      fields: {
        PK: "string",
        SK: "string",
        GSI1PK: "string",
        GSI1SK: "string",
      },
      primaryIndex: { hashKey: "PK", rangeKey: "SK" },
      globalIndexes: {
        // Auth lookup: GSI1PK = SUB#<cognitoSub>, GSI1SK = USER
        "gsi1": { hashKey: "GSI1PK", rangeKey: "GSI1SK" },
      },
      // On-demand billing so you pay nothing at zero traffic
      transform: {
        table: { billingMode: "PAY_PER_REQUEST" },
      },
    });

    return { eebraVaultName: eebraVault.name };
  },
});