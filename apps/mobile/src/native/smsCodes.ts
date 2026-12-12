import { requireOptionalNativeModule } from "expo";
import { msg } from "gt-react-native";
import { Alert, Platform } from "react-native";

import { makeTextedCodeReader, type TextedCodeNative } from "../features/threads/textedCodes";
import { m } from "../i18n/messages";

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<TextedCodeNative>("ScientSmsCodes")
    : null;

const dropped = () =>
  Alert.alert(
    m(msg("Code not inserted")),
    m(msg("No sign-in was waiting for that text any more.")),
  );

/** Android's SMS User Consent, or null where the phone has no such route (iOS, older builds). */
export const textedCodeReader = native === null ? null : makeTextedCodeReader(native, dropped);
