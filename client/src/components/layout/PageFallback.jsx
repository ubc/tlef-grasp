import { CalmSpinner } from "../ui/progress";

// Shown while a lazy-loaded page's code is fetched.
export default function PageFallback() {
  return (
    <div className="flex items-center justify-center p-24 text-muted">
      <CalmSpinner size="lg" className="mr-3" />
      Loading...
    </div>
  );
}
