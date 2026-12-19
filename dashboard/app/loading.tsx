import { SkeletonRows } from "@/components/Empty";

export default function Loading() {
  return (
    <div className="stack-lg">
      <div className="page-head">
        <span className="skeleton" style={{ width: 120 }} />
        <span className="skeleton" style={{ width: "60%", height: 28 }} />
      </div>
      <SkeletonRows />
    </div>
  );
}
