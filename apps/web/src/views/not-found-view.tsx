import { Link } from "react-router";
import { Button } from "../components/ui/button";

export function NotFoundView() {
  return (
    <div className="paper-canvas flex-1 flex flex-col items-center justify-center bg-background text-text p-6 text-center">
      <div className="relative z-10 flex flex-col items-center">
        <h1 className="font-display text-5xl font-medium text-primary mb-2">404</h1>
        <h2 className="font-display text-xl font-medium text-text mb-2">Page Not Found</h2>
        <p className="text-sm text-muted mb-6 max-w-sm">
          The page you are looking for does not exist or has been moved.
        </p>
        <Link to="/">
          <Button>Return to Chat</Button>
        </Link>
      </div>
    </div>
  );
}
