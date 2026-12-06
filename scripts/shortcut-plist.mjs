// The iPhone Shortcut as a plist (JSON here; build-shortcut.mjs converts it to binary and signs it). Kept separate so
// the tests can check its shape. Shortcuts' file format isn't documented by Apple: the keys below are the ones the
// Shortcuts app itself writes (as seen in exported files), and only the actions this needs are used.
//
//   0  Text                  the Share code (asked for when the Shortcut is added: the import question)
//   1  Repeat with Each      Shortcut Input (the shared photos), one at a time: Shortcuts puts only the first of
//                            several files in a form field
//   2    Get Contents of URL POST <site>/api/share-upload?claim=<Claim>, form field "photos" = Repeat Item,
//                            Authorization: Bearer <code>; the first time Claim is empty, so the site starts a claim
//   3    Get Dictionary Value  claim
//   4    If it has any value
//   5      Set Variable      Claim (the next photos join the same claim)
//   6    Otherwise
//   7      Get Dictionary Value  error
//   8      Show Alert        "Couldn't send the photos" + the site's message
//   9      Stop This Shortcut
//  10    End If
//  11  End Repeat
//  12  URL                   <site>/#/upload?claim=<Claim>
//  13  Open URLs             in Safari: the Upload page takes the photos from there

const OBJ = "￼"; // where a variable goes in a text with variables
const uuid = (n) => `5F0F1C3A-0000-4000-8000-${String(n).padStart(12, "0")}`;
const output = (n, name) => ({ Type: "ActionOutput", OutputUUID: uuid(n), OutputName: name });
const attachment = (value) => ({ Value: value, WFSerializationType: "WFTextTokenAttachment" });
const text = (string, vars = {}) => ({ Value: { string, attachmentsByRange: vars }, WFSerializationType: "WFTextTokenString" });
// A file in a form is a variable wrapped once more, as a "token attachment" parameter state. A bare
// WFTextTokenAttachment there made Shortcuts on iOS 26 abort when loading the Shortcut (WFPropertyListParameterValue
// assertion), while macOS still showed its preview.
const fileValue = (value) => ({ Value: attachment(value), WFSerializationType: "WFTokenAttachmentParameterState" });
const field = (key, type, value) => ({ WFItemType: type, WFKey: text(key), WFValue: value });
const dict = (items) => ({ Value: { WFDictionaryFieldValueItems: items }, WFSerializationType: "WFDictionaryFieldValue" });
const action = (id, params) => ({ WFWorkflowActionIdentifier: `is.workflow.actions.${id}`, WFWorkflowActionParameters: params });

export const SHARE_CODE_QUESTION = "Paste the Share code from the site's Upload page (Share from your phone → Make a Share code).";

export function shortcutPlist({ url, title }) {
  const bearer = "Bearer " + OBJ;
  const claimVar = { Type: "Variable", VariableName: "Claim" };
  const withClaim = (prefix) => text(prefix + OBJ, { [`{${prefix.length}, 1}`]: claimVar });
  const actions = [
    action("gettext", { UUID: uuid(0), WFTextActionText: "" }),
    action("repeat.each", { GroupingIdentifier: uuid(98), WFControlFlowMode: 0, WFInput: attachment({ Type: "ExtensionInput" }) }),
    action("downloadurl", {
      UUID: uuid(2),
      WFURL: withClaim(`${url}/api/share-upload?claim=`),
      WFHTTPMethod: "POST",
      WFHTTPBodyType: "Form",
      // WFItemType 5 is a file field.
      WFFormValues: dict([field("photos", 5, fileValue({ Type: "Variable", VariableName: "Repeat Item" }))]),
      ShowHeaders: true,
      WFHTTPHeaders: dict([
        field("Authorization", 0, text(bearer, { [`{${bearer.indexOf(OBJ)}, 1}`]: output(0, "Text") })),
        field("Accept", 0, text("application/json")),
      ]),
    }),
    action("getvalueforkey", { UUID: uuid(3), WFDictionaryKey: "claim", WFInput: attachment(output(2, "Contents of URL")) }),
    action("conditional", { GroupingIdentifier: uuid(99), WFControlFlowMode: 0, WFCondition: 100, WFInput: { Type: "Variable", Variable: attachment(output(3, "Dictionary Value")) } }),
    action("setvariable", { WFVariableName: "Claim", WFInput: attachment(output(3, "Dictionary Value")) }),
    action("conditional", { GroupingIdentifier: uuid(99), WFControlFlowMode: 1 }),
    action("getvalueforkey", { UUID: uuid(7), WFDictionaryKey: "error", WFInput: attachment(output(2, "Contents of URL")) }),
    action("alert", { WFAlertActionTitle: `Couldn't send the photos to ${title}`, WFAlertActionMessage: text(OBJ, { "{0, 1}": output(7, "Dictionary Value") }), WFAlertActionCancelButtonShown: false }),
    action("exit", {}),
    action("conditional", { GroupingIdentifier: uuid(99), WFControlFlowMode: 2 }),
    action("repeat.each", { GroupingIdentifier: uuid(98), WFControlFlowMode: 2, UUID: uuid(11) }),
    action("url", { UUID: uuid(12), WFURLActionURL: withClaim(`${url}/#/upload?claim=`) }),
    action("openurl", { WFInput: attachment(output(12, "URL")) }),
  ];
  return {
    WFWorkflowClientVersion: "2302.0.4",
    WFWorkflowMinimumClientVersion: 900,
    WFWorkflowMinimumClientVersionString: "900",
    WFWorkflowIcon: { WFWorkflowIconStartColor: 4282601983, WFWorkflowIconGlyphNumber: 59511 },
    WFWorkflowTypes: ["ActionExtension"], // in the Share Sheet
    WFWorkflowInputContentItemClasses: ["WFImageContentItem", "WFPhotoMediaContentItem", "WFGenericFileContentItem"],
    WFWorkflowHasShortcutInputVariables: true,
    WFWorkflowOutputContentItemClasses: [],
    WFQuickActionSurfaces: [],
    WFWorkflowImportQuestions: [{ ActionIndex: 0, Category: "Parameter", ParameterKey: "WFTextActionText", Text: SHARE_CODE_QUESTION, DefaultValue: "" }],
    WFWorkflowActions: actions,
  };
}
