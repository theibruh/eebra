import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ulid } from "ulid";
import type { PostConfirmationConfirmSignUpTriggerEvent } from "aws-lambda";

const rawClient = new DynamoDBClient({});
const docClient = DynamoDBDocumentClient.from(rawClient);

const tableName = process.env.EEBRA_TABLE_NAME!;

export const handler = async (event: PostConfirmationConfirmSignUpTriggerEvent) => {
  // Only run on first signup confirmation, not password resets
  if (event.triggerSource !== "PostConfirmation_ConfirmSignUp") {
    return event;
  }

  const cognitoSub = event.request.userAttributes.sub;
  const email = event.request.userAttributes.email;
  const orgId = ulid();
  const userId = cognitoSub;
  const timestamp = new Date().toISOString();

  await docClient.send(
    new TransactWriteCommand({
      TransactItems: [
        {
          Put: {
            TableName: tableName,
            Item: {
              PK: `ORG#${orgId}`,
              SK: "META",
              orgId,
              name: `${email}'s Organisation`,
              plan: "free",
              // Saved here so managers' "ask the owner" lines need one read
              ownerEmail: email,
              staffAccountCount: 0,
              createdAt: timestamp,
            },
            ConditionExpression: "attribute_not_exists(PK)",
          },
        },
        {
          Put: {
            TableName: tableName,
            Item: {
              PK: `ORG#${orgId}`,
              SK: `USER#${userId}`,
              GSI1PK: `SUB#${cognitoSub}`,
              GSI1SK: "USER",
              orgId,
              userId,
              cognitoSub,
              email,
              name: null,
              role: "owner",
              storeIds: [],
              createdAt: timestamp,
            },
            ConditionExpression: "attribute_not_exists(PK)",
          },
        },
      ],
    })
  );

  return event;
};