import { describe, expect, test } from "vitest";
import { privateCheck } from "./private-check.ts";

describe("the private check, on English and Chinese fixtures, true and false", () => {
  const looks = (text: string) => privateCheck(text);

  test("card numbers by their check digit, not any long number", () => {
    expect(looks("My card is 4111 1111 1111 1111, expires 08/29")).toContain("card");
    expect(looks("卡号 5500-0000-0000-0004")).toContain("card");
    expect(looks("Order 4111 1111 1111 1112 was shipped")).not.toContain("card");
    expect(looks("The population was 1234567890123 in the model")).not.toContain("card");
    // A timestamp that passes Luhn by chance is no issuer's number.
    expect(looks("archived at 20220129013453 by the library")).not.toContain("card");
    expect(looks("Amex 3782 822463 10005 on file")).toContain("card");
    expect(looks("ISBN 978-0-306-40615-7")).not.toContain("card");
    // At the end of a sentence, in both scripts (18 December 2026); never a part of a longer number.
    expect(looks("My card number is 4111 1111 1111 1111.")).toContain("card");
    expect(looks("It is 4111111111111111. Keep it safe")).toContain("card");
    expect(looks("卡 4111 1111 1111 1111。")).toContain("card");
    expect(looks("4111111111111111...")).toContain("card");
    expect(looks("reading 4111111111111111.25 in the table")).not.toContain("card");
    // Full-width digits are a decimal's too; the dot of "No." is no decimal's (Codex's read).
    expect(looks("读数 4111111111111111.２５")).not.toContain("card");
    expect(looks("version 3.4111111111111111")).not.toContain("card");
    expect(looks("Card No.4111111111111111.")).toContain("card");
    expect(looks("Reading: .4111111111111111")).not.toContain("card");
    expect(looks("Rate and card: .5 4111 1111 1111 1111")).toContain("card");
  });

  test("bank accounts: an IBAN by its check, digits named as an account", () => {
    expect(looks("Pay to GB82 WEST 1234 5698 7654 32")).toContain("account");
    expect(looks("Account number: 12345678, sort code 12-34-56")).toContain("account");
    expect(looks("账号：6222020200112233445")).toContain("account");
    expect(looks("GB82 WEST 1234 5698 7654 33 is not valid")).not.toContain("account");
  });

  test("keys and tokens, by their shapes and by looking random", () => {
    expect(
      looks("export OPENAI_API_KEY=" + ["sk-proj", "abcdefghijklmnop1234567890"].join("-")),
    ).toContain("key");
    expect(looks("token " + ["ghp", "aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"].join("_"))).toContain(
      "key",
    );
    expect(looks(["AKIA", "IOSFODNN7EXAMPLE"].join(""))).toContain("key");
    expect(looks("-----BEGIN PRIVATE KEY-----\nMIIE")).toContain("key");
    expect(looks(`secret: ${["q8Zt3kLm9Pw2Rx7Vb", "4Nc6Jh1Gf5Ds0Ae"].join("")}`)).toContain("key");
    expect(
      looks("See https://en.wikipedia.org/wiki/Hamster_cage_construction_guidelines"),
    ).not.toContain("key");
    expect(
      looks("sha256 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    ).not.toContain("key");
  });

  test("passwords and codes next to the words that name them", () => {
    expect(looks("The wifi password is hunter2!")).toContain("password");
    expect(looks("密码：abc12345")).toContain("password");
    expect(looks("Your verification code is 482913")).toContain("code");
    expect(looks("【某某银行】验证码 739201，五分钟内有效")).toContain("code");
    expect(looks("Choose a strong password for every site.")).not.toContain("password");
    expect(looks("The code is on GitHub, version 2024.")).not.toContain("code");
  });

  test("identity numbers by their check character or their words", () => {
    expect(looks("身份证号 11010519491231002X")).toContain("identity");
    expect(looks("ID 110105194912310021")).not.toContain("identity");
    expect(looks("SSN: 123-45-6789")).toContain("identity");
    expect(looks("My national insurance number is AB 12 34 56 C")).toContain("identity");
    expect(looks("Passport No. E12345678")).toContain("identity");
    expect(looks("Call 123-45-6789 for pizza")).not.toContain("identity");
  });

  test("an ordinary article finds nothing", () => {
    const article =
      "Hamsters are small rodents. They run up to 9 km a night on a wheel, and the Syrian hamster " +
      "was first described in 1839. 仓鼠是一种小型啮齿动物，夜里会在跑轮上跑很久。Prices start at $15 and $30.";
    expect(looks(article)).toEqual([]);
  });
});
