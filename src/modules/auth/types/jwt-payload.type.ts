export const JWT_ISSUER = 'electronic-contract-backend';
export const JWT_ACCESS_AUDIENCE = 'electronic-contract-api';
export const JWT_REFRESH_AUDIENCE = 'electronic-contract-refresh';

export interface AccessTokenPayload {
  sub: string;
  sid: string;
  tokenType: 'access';
  iat?: number;
  exp?: number;
}

export interface RefreshTokenPayload {
  sub: string;
  sid: string;
  tokenType: 'refresh';
  iat?: number;
  exp?: number;
}
