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
    const isLiveStage = $app.stage === "production";

    const eebraTable = new sst.aws.Dynamo("EebraTable", {
      // AWS refuses to delete the table until this is turned off
      deletionProtection: true,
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
        // The most the table does each second, so a flood or a runaway loop can't run up a big bill. Past it people
        // are asked to try again in a minute. Running flat out all day costs about $39 US.
        table: (args) => {
          args.billingMode = "PAY_PER_REQUEST";
          args.onDemandThroughput = { maxReadRequestUnits: 1000, maxWriteRequestUnits: 200 };
          args.globalSecondaryIndexes = $output(args.globalSecondaryIndexes).apply((indexes) =>
            (indexes ?? []).map((index) => ({
              ...index,
              onDemandThroughput: { maxReadRequestUnits: 200, maxWriteRequestUnits: 200 },
            })),
          );
        },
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
          // The email Cognito sends when an owner invites a manager. It must keep {username} and {####}.
          adminCreateUserConfig: {
            // Nobody can sign up on live until launch day. Take this line out to open the doors.
            allowAdminCreateUserOnly: isLiveStage,
            inviteMessageTemplate: {
              emailSubject: "You have been invited to Eebra",
              emailMessage:
                "You have been invited to Eebra, the rostering app your workplace uses.<br><br>" +
                "Sign in with your email {username} and this temporary password: {####}<br><br>" +
                "You will choose your own password when you first sign in. The temporary password works for 7 days.",
              // AWS requires this even though the pool never sends SMS
              smsMessage: "Eebra invite. Email {username}, temporary password {####}",
            },
          },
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

    // Billing stays switched off until every one of these is set (packages/backend/src/stripe/settings.ts). They sit in the
    // S3 bucket SST already has, so they add no AWS resource. Set them with "sst secret set", never in this file.
    const billingSettings = {
      STRIPE_SECRET_KEY: new sst.Secret("StripeSecretKey", "off").value,
      // What Stripe signs its messages to us with
      STRIPE_MESSAGE_SECRET: new sst.Secret("StripeMessageSecret", "off").value,
      // Scrambles the notes of who had a free trial. Changing it later forgets every past trial.
      TRIAL_NOTE_KEY: new sst.Secret("TrialNoteKey", "off").value,
      // Where Stripe sends people back to. Not private, but it differs between dev and live.
      WEBSITE_ADDRESS: new sst.Secret("WebsiteAddress", "http://localhost:5173").value,
    };

    const eebraApi = new sst.aws.Function("EebraApi", {
      handler: "packages/backend/src/handler.handler",
      url: { cors: false },
      link: [eebraTable],
      // Owners invite and remove managers, so the API may create, read and delete users in this pool only
      permissions: [
        {
          actions: ["cognito-idp:AdminCreateUser", "cognito-idp:AdminGetUser", "cognito-idp:AdminDeleteUser"],
          resources: [eebraAuth.arn],
        },
      ],
      environment: {
        EEBRA_TABLE_NAME: eebraTable.name,
        USER_POOL_ID: eebraAuth.id,
        USER_POOL_CLIENT_ID: eebraAuthClient.id,
        ...billingSettings,
      },
      logging: {
        retention: "1 week",
      },
    });

    // Once a night, looks at every trial and plan, then deletes businesses that closed their account more than 90 days ago. Free at this size: one run a day.
    new sst.aws.CronV2("EebraClosedAccounts", {
      schedule: "cron(30 3 * * ? *)",
      timezone: "Australia/Sydney",
      // A run that fails or is cut off is finished by the next night's
      retries: 0,
      function: {
        handler: "packages/backend/src/closed-accounts-handler.handler",
        timeout: "5 minutes",
        link: [eebraTable],
        permissions: [{ actions: ["cognito-idp:AdminGetUser", "cognito-idp:AdminDeleteUser"], resources: [eebraAuth.arn] }],
        environment: {
          EEBRA_TABLE_NAME: eebraTable.name,
          USER_POOL_ID: eebraAuth.id,
          ...billingSettings,
        },
        logging: {
          retention: "1 week",
        },
      },
    });

    // GitHub's deploy logs are public, so live prints none of these
    if (isLiveStage) return {};
    return {
      eebraTableName: eebraTable.name,
      userPoolId: eebraAuth.id,
      userPoolClientId: eebraAuthClient.id,
      apiUrl: eebraApi.url,
    };
  },
});