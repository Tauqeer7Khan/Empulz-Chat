import { SignJWT, jwtVerify } from "jose";

export interface TokenPrincipal {
  userId: string;
  sessionId: string;
}

export async function signAccessToken(principal: TokenPrincipal, secret: string): Promise<string> {
  const secretBytes = new TextEncoder().encode(secret);
  return new SignJWT({ sid: principal.sessionId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(principal.userId)
    .setIssuer("empulz-chat")
    .setAudience("empulz-client")
    .setIssuedAt()
    .setExpirationTime("15m")
    .sign(secretBytes);
}

export async function verifyAccessToken(token: string, secret: string): Promise<TokenPrincipal> {
  const secretBytes = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, secretBytes, {
    algorithms: ["HS256"],
    issuer: "empulz-chat",
    audience: "empulz-client",
  });

  if (typeof payload.sub !== "string" || typeof payload.sid !== "string") {
    throw new Error("Invalid JWT payload claims");
  }

  return {
    userId: payload.sub,
    sessionId: payload.sid,
  };
}
