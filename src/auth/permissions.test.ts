import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildSchema, isInputObjectType } from "graphql";
import { typeDefs } from "../schema/typeDefs.js";
import { FIELD_PERMISSIONS, PUBLIC_FIELDS } from "./permissions.js";

// Cheap, high-value guardrails over the schema + permission map:
//  1. Every Query/Mutation field is either permission-gated in
//     FIELD_PERMISSIONS or explicitly listed as public - a new field can
//     never silently ship without an authorization decision.
//  2. Checkout/cart/payment inputs carry no price/total/amount field:
//     the client can never dictate a charge amount.

const schema = buildSchema(typeDefs);

describe("field permission coverage", () => {
  test("every Query/Mutation field has a permission entry or is public", () => {
    const missing: string[] = [];
    for (const typeName of ["Query", "Mutation"] as const) {
      const type = schema.getType(typeName);
      assert.ok(type && "getFields" in type, `${typeName} type exists`);
      for (const fieldName of Object.keys(type.getFields())) {
        const key = `${typeName}.${fieldName}`;
        if (!(key in FIELD_PERMISSIONS) && !PUBLIC_FIELDS.has(key)) {
          missing.push(key);
        }
      }
    }
    assert.deepEqual(missing, []);
  });

  test("no stale permission/public entries for fields that do not exist", () => {
    const stale: string[] = [];
    for (const key of [...Object.keys(FIELD_PERMISSIONS), ...PUBLIC_FIELDS]) {
      const [typeName, fieldName] = key.split(".");
      const type = schema.getType(typeName);
      if (!type || !("getFields" in type) || !(fieldName in type.getFields())) {
        stale.push(key);
      }
    }
    assert.deepEqual(stale, []);
  });
});

describe("no client-supplied charge amount", () => {
  // (Not /cod/: that would false-positive on postalCode/paymentMethodCode;
  // a codAmount field is caught by /amount/.)
  const FORBIDDEN_INPUT_FIELDS = /price|total|amount|charge/i;
  // Seller price-setting inputs are the one legitimate exception: a seller
  // sets their own product price (store-scoped), stored server-side.
  const SELLER_PRICE_INPUTS = new Set(["CreateProductInput", "UpdateProductInput"]);

  test("checkout/cart/payment inputs have no price/total/amount field", () => {
    const offenders: string[] = [];
    for (const type of Object.values(schema.getTypeMap())) {
      if (!isInputObjectType(type) || SELLER_PRICE_INPUTS.has(type.name)) continue;
      for (const fieldName of Object.keys(type.getFields())) {
        if (FORBIDDEN_INPUT_FIELDS.test(fieldName)) {
          offenders.push(`${type.name}.${fieldName}`);
        }
      }
    }
    assert.deepEqual(offenders, []);
  });

  test("CheckoutInput is exactly address/method/idempotency/items", () => {
    const checkout = schema.getType("CheckoutInput");
    assert.ok(checkout && isInputObjectType(checkout));
    assert.deepEqual(
      Object.keys(checkout.getFields()).sort(),
      ["addressId", "idempotencyKey", "items", "paymentMethodCode"],
    );
  });
});
