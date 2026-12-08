import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

import { makeTextedCodeReader, type TextedCodeNative } from "../features/threads/textedCodes";

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<TextedCodeNative>("ScientSmsCodes")
    : null;

/** Android's SMS User Consent, or null where the phone has no such route (iOS, older builds). */
export const textedCodeReader = native === null ? null : makeTextedCodeReader(native);
