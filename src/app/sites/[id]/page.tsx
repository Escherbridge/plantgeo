import { notFound } from "next/navigation";
import { SitePostView } from "@/components/sites/SitePostView";
import { publicPageMetadata } from "@/lib/public-metadata";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const metadata = publicPageMetadata({
  title: "Site Post — PlantGeo",
  description:
    "View a PlantGeo site's interventions, research dossier, attached AI analysis sessions, site plans, and community discussion.",
  path: "/sites",
});

export const dynamic = "force-dynamic";

export default async function SitePostPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!UUID_PATTERN.test(id)) {
    notFound();
  }
  return <SitePostView siteId={id} />;
}
