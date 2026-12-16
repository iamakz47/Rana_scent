// PREVIEW ONLY — never merge. Background-normalised copies of the product
// photos, served from /public/preview-media instead of Supabase Storage so
// the preview deployment can show them without touching production storage
// or the database. Drop this commit before merging the branch.
export const PREVIEW_MEDIA_WIDTHS = [320, 640, 960, 1280, 1600, 2048] as const;

export const PREVIEW_MEDIA_IDS: ReadonlySet<string> = new Set([
  "071de9d1-f59a-425d-906c-66ff1a6f3497",
  "08c30a44-20f5-4d08-a6dc-477d02ebee00",
  "105f535c-affb-4994-841d-2c8a609dacf1",
  "10de36fe-a7e3-4b8d-a855-e6a132c6e727",
  "17cc38e7-7e19-4280-992d-58102d5aef12",
  "17f00fb4-dcc5-4546-8e14-9dda57318eca",
  "257e3c75-015c-413c-a1d9-fa884c45b7b8",
  "2f0cb4fa-193e-4962-af58-ddc70ba561d2",
  "3324d69c-9305-4fb7-a0f8-32453a2d4541",
  "34d7d322-466c-43b8-9fee-1d42a120fab8",
  "3c3c32a3-3c8d-4654-bdc5-94b47d836638",
  "40752809-3ad5-4925-85be-f0eb0078fc71",
  "49683eb0-2148-4c95-bd70-8199ce928012",
  "4a3ca007-b375-4886-bebe-e48ee2ea30f9",
  "5353dace-a757-4203-bf43-b4d51f4e0af7",
  "537ce97f-6c84-485e-8acf-ffda07ba16f5",
  "5bc9b72f-3cb1-4dbc-ac08-944fc69940d9",
  "62376e93-a250-40d5-84e4-2d9d41f738df",
  "76b8e168-303e-4821-9d6f-2fba10bc4f07",
  "977e0aed-a1a7-4bea-8f16-f605197f22f6",
  "9b90325d-4c51-42fd-bbfe-3781eb7f4f03",
  "9baad358-2056-4a6b-9dbc-cab32fc92dac",
  "a0bbad75-fd83-449e-bf3e-3cdcaa190e92",
  "a855c3bf-eaf0-44da-a912-edc0b33d8f98",
  "af045783-4c36-4e80-a0e2-826fb47f0800",
  "b02c075b-a653-44cc-89e2-41094534ab62",
  "b2744113-d8c6-4e97-a99c-11112d67cac1",
  "c0f9ec9f-4f95-4017-9b39-6656e61644c1",
  "c2a9888f-f3c6-4632-8213-2da93e11ae74",
  "dc19a2ad-e06a-49c3-ac71-45076d48e4d7",
  "e6e466ca-c6d3-4523-9a83-270535bc825e",
  "f0897a61-25f2-4c58-a39b-52c4abcb2410",
  "f22d6bc2-e5cf-4cf4-93d3-6d368f4356eb",
  "fc1c7c46-0297-4a49-bd62-b694a585fb68",
]);

// "library/<id>.jpg" -> "<id>" when a processed preview copy exists.
export function previewMediaId(path: string): string | undefined {
  const match = /^library\/([0-9a-f-]{36})\.[a-z]+$/i.exec(path);
  return match && PREVIEW_MEDIA_IDS.has(match[1]) ? match[1] : undefined;
}
