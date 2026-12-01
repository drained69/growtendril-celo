import { Gift } from "lucide-react";
import { requireProject } from "@/server/auth/current";
import { Card, CardBody, CardHeader, LinkButton, PageHeader } from "@/components/ui";
import { NewOpenCampaignForm } from "@/components/features/campaigns/open-forms";
import { judgeAvailable } from "@/server/domain/growth/contest-judge";

export default async function NewOpenCampaign() {
  await requireProject("manage_policy");
  return <div className="mx-auto max-w-2xl space-y-5">
    <PageHeader title="New campaign" description="Pay people for posting about your business. Pay everyone who does it right, or run a contest and pay the best. Anyone with the link can join." actions={<LinkButton href="/app/campaigns">All campaigns</LinkButton>} />
    <Card><CardHeader title="What's the deal?" icon={<Gift />} description="You can change these until you set the money aside." /><CardBody><NewOpenCampaignForm contests={judgeAvailable()} /></CardBody></Card>
    <div className="space-y-2 text-xs text-ink-3">
      <p><strong className="text-ink-2">How people get paid.</strong> Each person agrees to your terms and gets a personal code to put in their post. GrowTendril checks the post. When it passes, the reward waits 3 days so you can object, then goes to their wallet automatically.</p>
      <p><strong className="text-ink-2">How a contest is judged.</strong> Nothing is scored until entries close, so nobody can tune a post to the judge. Then each post is read three times without the writer&apos;s name, followers or likes, and the middle score counts. Copies, and posts written to the judge instead of to readers, are set aside for you. The AI only gives scores: it can&apos;t move money, add a winner or change a prize.</p>
      <p><strong className="text-ink-2">Where the money sits.</strong> You set the whole amount aside from your own wallet into a contract on the Celo network before anyone joins. It can only go to approved people, or back to you. GrowTendril never holds it.</p>
    </div>
  </div>;
}
