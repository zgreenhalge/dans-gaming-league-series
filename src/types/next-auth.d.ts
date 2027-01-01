import "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      name?: string | null;
      email?: string | null;
      image?: string | null;
      steamId?: string | null;
      playerId?: number | null;
      playerName?: string | null;
      isAdmin?: boolean;
    };
  }
}

declare module "next-auth" {
  /** What a provider's `authorize()` returns, as the `jwt` callback reads it at sign-in. */
  interface User {
    steamId?: string;
    devPlayerId?: number;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    steamId?: string;
    avatarUrl?: string;
    playerId?: number | null;
    playerName?: string | null;
    isAdmin?: boolean;
  }
}
