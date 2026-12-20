import { describe, expect, it } from "vite-plus/test";

import { buildDeviceInviteUrl, reachableOrigin, readDeviceInvite } from "./deviceInvite";

describe("device invite links", () => {
  const machines = [
    { host: null, token: "OWNCODE" },
    { host: "http://10.0.0.7:5733", token: "AB+C/D=" },
    { host: "https://box.example.com", token: "XYZ" },
  ];

  it("reads back the machines it was made for, with the codes only in the hash", () => {
    const url = new URL(buildDeviceInviteUrl("http://10.0.0.5:5733", machines));
    expect(url.origin + url.pathname + url.search).toBe("http://10.0.0.5:5733/pair");
    expect(readDeviceInvite(url)).toEqual(machines);
  });

  it("ignores other links and broken entries", () => {
    expect(readDeviceInvite(new URL("http://a/pair#token=ONE"))).toEqual([]);
    expect(readDeviceInvite(new URL("http://a/settings#add=ONE@."))).toEqual([]);
    expect(
      readDeviceInvite(
        new URL(
          "http://a/pair#add=@http://b&add=ONE&add=ONE@javascript:alert(1)&add=TWO@http://c/x",
        ),
      ),
    ).toEqual([{ host: "http://c", token: "TWO" }]);
  });

  it("does not offer an address that only means this machine", () => {
    expect(reachableOrigin("http://127.0.0.1:5733/")).toBeNull();
    expect(reachableOrigin("http://localhost:5733")).toBeNull();
    expect(reachableOrigin(null)).toBeNull();
    expect(reachableOrigin("http://10.0.0.7:5733/")).toBe("http://10.0.0.7:5733");
  });
});
