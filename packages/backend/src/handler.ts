import serverlessHttp from "serverless-http";
import { eebraApp } from "./app";

export const handler = serverlessHttp(eebraApp);