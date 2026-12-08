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
    const eebraTable = new sst.aws.Dynamo("EebraTable", {
      fields: {
        PK: "string",
        SK: "string",
        GSI1PK: "string",
        GSI1SK: "string",
      },
      primaryIndex: { hashKey: "PK", rangeKey: "SK" },
      globalIndexes: {
        gsi1: { hashKey: "GSI1PK", rangeKey: "GSI1SK" },
      },
      transform: {
        table: { billingMode: "PAY_PER_REQUEST" },
      },
    });

    // Cognito User Pool for signup and login
    const eebraAuth = new sst.aws.CognitoUserPool("EebraAuth", {
      usernames: ["email"],
      transform: {
        userPool: {
          passwordPolicy: {
            minimumLength: 8,
            requireLowercase: true,
            requireUppercase: true,
            requireNumbers: true,
            requireSymbols: false,
          },
          autoVerifiedAttributes: ["email"],
        },
      },
    });

    // Web client for the React frontend (no secret, public client)
    const eebraAuthClient = eebraAuth.addClient("EebraAuthClient");

    return {
      eebraTableName: eebraTable.name,
      userPoolId: eebraAuth.id,
      userPoolClientId: eebraAuthClient.id,
    };
  },
});