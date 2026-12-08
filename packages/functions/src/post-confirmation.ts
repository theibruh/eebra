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

  await docClient.send(
    new TransactWriteCommand({
      TransactItems: [
        {
          // Create the Org record
          Put: {
            TableName: tableName,
            Item: {
              PK: `ORG#${orgId}`,
              SK: "METADATA",
              orgId,
              orgName: `${email}'s Organisation`,
              createdAt: new Date().toISOString(),
            },
            ConditionExpression: "attribute_not_exists(PK)",
          },
        },
        {
          // Create the User record linked to the Org
          Put: {
            TableName: tableName,
            Item: {
              PK: `ORG#${orgId}`,
              SK: `USER#${cognitoSub}`,
              GSI1PK: `SUB#${cognitoSub}`,
              GSI1SK: "USER",
              cognitoSub,
              email,
              role: "owner",
              orgId,
              createdAt: new Date().toISOString(),
            },
            ConditionExpression: "attribute_not_exists(PK)",
          },
        },
      ],
    })
  );

  return event;
};