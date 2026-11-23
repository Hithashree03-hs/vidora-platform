import type { ComponentProps } from "react";
import AuthScreen from "../AuthScreen";

export default function LoginPage(props: ComponentProps<typeof AuthScreen>) {
  return <AuthScreen {...props} />;
}
