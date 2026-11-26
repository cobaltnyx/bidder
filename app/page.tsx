import { listCandidates } from "@/lib/analyze";
import Matcher from "./Matcher";

export const dynamic = "force-dynamic";

export default function Page() {
  return <Matcher candidates={listCandidates()} />;
}
