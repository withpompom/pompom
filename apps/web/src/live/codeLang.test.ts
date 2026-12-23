import { describe, expect, it } from "vitest";
import { languageOf, withLanguage, writtenLanguage } from "./codeLang.ts";

describe("a code block's language", () => {
  it("reads the usual name whatever alias was written", () => {
    expect(languageOf("py")).toEqual({ word: "python", name: "Python" });
    expect(languageOf("sh").name).toBe("Bash");
    expect(languageOf("yml").name).toBe("YAML");
    expect(languageOf("c++").name).toBe("C++");
    expect(languageOf("TS").name).toBe("TypeScript");
    expect(languageOf("toml").name).toBe("TOML");
    expect(languageOf("brainfunk").name).toBe("brainfunk");
    expect(languageOf("").word).toBe("");
    expect(languageOf("text").word).toBe("");
    expect(languageOf("constructor")).toEqual({ word: "constructor", name: "constructor" });
    // In the list, so a diagram written without its word can be made one (10 November 2026).
    expect(languageOf("mermaid")).toEqual({ word: "mermaid", name: "Mermaid" });
  });

  it("is read after both fences, in quotes and lists, with what follows it", () => {
    expect(writtenLanguage("```py")).toBe("py");
    expect(writtenLanguage("~~~ yaml title=x")).toBe("yaml");
    expect(writtenLanguage("> > ```js {1,3}")).toBe("js");
    expect(writtenLanguage("  ```")).toBe("");
  });

  it("is written after the opening fence, keeping what follows and what stands before", () => {
    expect(withLanguage("```py", "python")).toBe("```python");
    expect(withLanguage("```", "go")).toBe("```go");
    expect(withLanguage("~~~ yaml title=x", "json")).toBe("~~~ json title=x");
    expect(withLanguage("> ```js {1,3}", "typescript")).toBe("> ```typescript {1,3}");
    expect(withLanguage("  ````c++", "cpp")).toBe("  ````cpp");
    expect(withLanguage("```py {x}", "")).toBe("``` {x}");
    expect(withLanguage("```py", "")).toBe("```");
    expect(withLanguage("```{python}", "bash")).toBe("```bash {python}");
    expect(withLanguage("- ~~~py", "rust")).toBe("- ~~~rust");
    expect(writtenLanguage("- ~~~py")).toBe("py");
    expect(withLanguage("Not a fence", "go")).toBeNull();
  });
});
