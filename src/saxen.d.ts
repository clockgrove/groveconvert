/** The part of saxen used here; the package ships no types. */
declare module "saxen" {
  export class Parser {
    on(event: "error", listener: (error: Error) => void): this;
    on(
      event: "openTag",
      listener: (
        name: string,
        attributes: () => Record<string, string>,
        decode: (text: string) => string,
      ) => void,
    ): this;
    write(xml: string): void;
    end(): void;
  }
}
