import * as Effect from "effect/Effect";

export const makeKey = (kid: string, audience: string, now: number) =>
  Effect.promise(async () => {
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const pair = await crypto.subtle.generateKey(
      { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ["sign", "verify"],
    );
    const { n, e } = await crypto.subtle.exportKey("jwk", pair.publicKey);
    return {
      jwk: { kty: "RSA", use: "sig", alg: "RS256", kid, n, e },
      sign: (header: object, claims: object) =>
        Effect.promise(async () => {
          const encode = (value: object) =>
            Buffer.from(JSON.stringify(value)).toString("base64url");
          const input = `${encode({ alg: "RS256", kid, typ: "JWT", ...header })}.${encode({
            sub: "user_1",
            aud: audience,
            exp: now + 60,
            ...claims,
          })}`;
          const signature = await crypto.subtle.sign(
            algorithm.name,
            pair.privateKey,
            Buffer.from(input),
          );
          return `${input}.${Buffer.from(signature).toString("base64url")}`;
        }),
    };
  });
