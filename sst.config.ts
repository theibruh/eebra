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

    const eebraAuth = new sst.aws.CognitoUserPool("EebraAuth", {
      usernames: ["email"],
      triggers: {
        postConfirmation: {
          handler: "packages/functions/src/post-confirmation.handler",
          link: [eebraTable],
          environment: {
            EEBRA_TABLE_NAME: eebraTable.name,
          },
          logging: {
            retention: "1 week",
          },
        },
      },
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

    const eebraAuthClient = eebraAuth.addClient("EebraAuthClient", {
      transform: {
        client: {
          explicitAuthFlows: [
            "ALLOW_USER_PASSWORD_AUTH",
            "ALLOW_USER_SRP_AUTH",
            "ALLOW_REFRESH_TOKEN_AUTH",
          ],
        },
      },
    });

    const eebraApi = new sst.aws.Function("EebraApi", {
      handler: "packages/backend/src/handler.handler",
      url: { cors: false },
      link: [eebraTable],
      environment: {
        EEBRA_TABLE_NAME: eebraTable.name,
        USER_POOL_ID: eebraAuth.id,
        USER_POOL_CLIENT_ID: eebraAuthClient.id,
      },
      logging: {
        retention: "1 week",
      },
    });

    return {
      eebraTableName: eebraTable.name,
      userPoolId: eebraAuth.id,
      userPoolClientId: eebraAuthClient.id,
      apiUrl: eebraApi.url,
    };
  },
});