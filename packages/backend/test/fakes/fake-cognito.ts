import { randomUUID } from "node:crypto";
import {
  LimitExceededException,
  UnsupportedUserStateException,
  UserNotFoundException,
  UsernameExistsException,
} from "@aws-sdk/client-cognito-identity-provider";

// A stand in for the user pool: invite, look up, resend and delete, with the same refusals.

interface CommandLike {
  constructor: { name: string };
  input: Record<string, unknown>;
}

export interface FakeCognitoUser {
  sub: string;
  email: string;
  status: "FORCE_CHANGE_PASSWORD" | "CONFIRMED";
  // False once the person changes their own email and hasn't confirmed the new one
  emailVerified: boolean;
}

const meta = { $metadata: {} };

export class FakeCognito {
  private users = new Map<string, FakeCognitoUser>();
  // Every email Cognito would have sent: the address and whether it was a resend
  readonly emailsSent: { email: string; resend: boolean }[] = [];
  readonly log: { command: string; input: Record<string, unknown> }[] = [];
  private failures: { command: string; error: Error }[] = [];

  reset(): void {
    this.users.clear();
    this.emailsSent.length = 0;
    this.log.length = 0;
    this.failures = [];
  }

  failNext(command: string, error: Error): void {
    this.failures.push({ command, error });
  }

  // Direct setup: a person who already exists in the pool
  add(email: string, status: FakeCognitoUser["status"] = "CONFIRMED", sub: string = randomUUID()): FakeCognitoUser {
    const user: FakeCognitoUser = { sub, email: email.toLowerCase(), status, emailVerified: true };
    this.users.set(user.email, user);
    return user;
  }

  find(email: string): FakeCognitoUser | undefined {
    return this.users.get(email.toLowerCase());
  }

  count(): number {
    return this.users.size;
  }

  async send(command: CommandLike): Promise<Record<string, unknown>> {
    const name = command.constructor.name;
    const input = command.input;
    this.log.push({ command: name, input });
    if (input.UserPoolId !== process.env.USER_POOL_ID) throw new Error(`Wrong user pool: ${String(input.UserPoolId)}`);
    const failureIndex = this.failures.findIndex((failure) => failure.command === name);
    if (failureIndex >= 0) {
      const [failure] = this.failures.splice(failureIndex, 1);
      throw failure!.error;
    }
    const asked = String(input.Username ?? "").toLowerCase();
    // Cognito finds a person by their email or by their id
    const username = this.users.has(asked) ? asked : ([...this.users.values()].find((user) => user.sub === asked)?.email ?? asked);

    switch (name) {
      case "AdminGetUserCommand": {
        const user = this.users.get(username);
        if (!user) throw new UserNotFoundException({ message: "User does not exist.", ...meta });
        return {
          Username: user.email,
          UserStatus: user.status,
          UserAttributes: [
            { Name: "sub", Value: user.sub },
            { Name: "email", Value: user.email },
            { Name: "email_verified", Value: String(user.emailVerified) },
          ],
        };
      }
      case "AdminCreateUserCommand": {
        const existing = this.users.get(username);
        if (input.MessageAction === "RESEND") {
          if (!existing) throw new UserNotFoundException({ message: "User does not exist.", ...meta });
          if (existing.status !== "FORCE_CHANGE_PASSWORD") {
            throw new UnsupportedUserStateException({ message: "User is not in a state that allows resending the invite", ...meta });
          }
          this.emailsSent.push({ email: existing.email, resend: true });
          return { User: { Username: existing.email } };
        }
        if (existing) throw new UsernameExistsException({ message: "An account with the given email already exists.", ...meta });
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username)) {
          throw new Error(`Cognito would refuse this username: ${username}`);
        }
        const created = this.add(username, "FORCE_CHANGE_PASSWORD");
        this.emailsSent.push({ email: created.email, resend: false });
        return {
          User: {
            Username: created.email,
            Attributes: [
              { Name: "sub", Value: created.sub },
              { Name: "email", Value: created.email },
            ],
          },
        };
      }
      case "AdminDeleteUserCommand": {
        if (!this.users.delete(username)) throw new UserNotFoundException({ message: "User does not exist.", ...meta });
        return {};
      }
      default:
        throw new Error(`The fake pool does not support ${name}`);
    }
  }
}

// What Cognito answers when its daily email allowance is used up
export function emailLimitError(): LimitExceededException {
  return new LimitExceededException({ message: "Exceeded daily email limit for the operation or the account.", ...meta });
}
