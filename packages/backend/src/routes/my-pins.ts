import { Router } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { pinProblem } from "@eebra/core/kiosk";
import { ID_PATTERN, readBody, readParam } from "../route-helpers";
import { PIN_CLASH_MESSAGE, writePin, type KioskPinRecord } from "./kiosk-pins";
import { readPlace } from "./my-roster";

const myPinsDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const myPinsTableName = process.env.EEBRA_TABLE_NAME!;

const NOT_ON_LIST = "You are not on that store's Staff list";

// Anyone with a sign in chooses their own kiosk PIN, for each store whose Staff list their login is on. They already
// proved who they are with a password, which is stronger than the PIN, so the old PIN isn't asked for. Nobody can read
// a PIN back, here or anywhere. Managers can still reset or clear it (kiosk-pins.ts).
export const myPinsRouter = Router();

// GET /my/pins: each store, whether a PIN is set, and when and by whom it was last changed
myPinsRouter.get("/", async (req, res) => {
  const auth = req.auth!;
  const places = await Promise.all(auth.staffLinks.map((link) => readPlace(auth, link)));
  const pins = await Promise.all(
    places.flatMap((place) =>
      place
        ? [
            myPinsDocClient
              .send(
                new GetCommand({
                  TableName: myPinsTableName,
                  Key: { PK: `STORE#${place.store.storeId}`, SK: `PIN#${place.person.staffId}` },
                  ProjectionExpression: "setAt, setByUserId, setByEmail",
                  ConsistentRead: true,
                }),
              )
              .then((found) => {
                const pin = found.Item as Pick<KioskPinRecord, "setAt" | "setByUserId" | "setByEmail"> | undefined;
                return { storeId: place.store.storeId, storeName: place.store.name, pin: pin ? pinView(pin, auth.userId) : null };
              }),
          ]
        : [],
    ),
  );
  pins.sort((left, right) => left.storeName.localeCompare(right.storeName));
  res.json({ places: pins });
});

function pinView(pin: Pick<KioskPinRecord, "setAt" | "setByUserId" | "setByEmail">, userId: string) {
  return { setAt: pin.setAt, setByYou: pin.setByUserId === userId, setByEmail: pin.setByEmail };
}

// PUT /my/pins/:storeId { pin }: the same rules and banned PINs as one a manager types
myPinsRouter.put("/:storeId", async (req, res) => {
  const storeId = readParam(req, "storeId");
  if (!storeId || !ID_PATTERN.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return;
  }
  const body = readBody(req, res, ["pin"]);
  if (!body) return;
  const problem = pinProblem(body.pin);
  if (problem) {
    res.status(400).json({ error: problem });
    return;
  }
  const auth = req.auth!;
  const link = auth.staffLinks.find((candidate) => candidate.storeId === storeId);
  const place = link ? await readPlace(auth, link) : null;
  if (!place) {
    res.status(404).json({ error: NOT_ON_LIST });
    return;
  }
  const { store, person } = place;
  const saved = await writePin(auth, store, { staffId: person.staffId, name: person.fullName }, body.pin as string, auth.userId);
  if (saved === "gone") {
    res.status(404).json({ error: NOT_ON_LIST });
    return;
  }
  if (saved === "clash") {
    res.status(409).json({ error: PIN_CLASH_MESSAGE });
    return;
  }
  res.json({ storeId, storeName: store.name, pin: pinView(saved, auth.userId) });
});
