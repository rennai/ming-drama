declare module "jsdom" {
  export class VirtualConsole {
    on(event: string, listener: (...args: unknown[]) => void): this;
  }

  export class CookieJar {
    setCookie(cookieOrStr: string, currentUrl: string): Promise<unknown>;
    getCookieString(currentUrl: string): Promise<string>;
  }

  export function requestInterceptor(
    fn: (
      request: Request,
      context: { element: Element | null },
    ) => Response | undefined | Promise<Response | undefined>,
  ): unknown;

  export interface JSDOMOptions {
    url?: string;
    referrer?: string;
    resources?:
      | "usable"
      | {
          userAgent?: string;
          interceptors?: unknown[];
        };
    cookieJar?: CookieJar;
    virtualConsole?: VirtualConsole;
    runScripts?: "dangerously" | "outside-only";
    pretendToBeVisual?: boolean;
  }

  export class JSDOM {
    constructor(html?: string, options?: JSDOMOptions);
    readonly window: Window &
      typeof globalThis & {
        bdms?: unknown;
        _SdkGlueInit?: (cfg: unknown) => void;
      };
  }
}
