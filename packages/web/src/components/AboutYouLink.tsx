import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { fetchMyNotices, lastNoticeCount } from "../api-client";

// For a manager who also works shifts: their bell opens the Inbox, so this is the way on to the news about themselves
export function AboutYouLink() {
  const [count, setCount] = useState(lastNoticeCount() ?? 0);
  useEffect(() => {
    let abandoned = false;
    fetchMyNotices()
      .then((mine) => {
        if (!abandoned) setCount(mine.newCount);
      })
      .catch(() => undefined);
    return () => {
      abandoned = true;
    };
  }, []);
  return (
    <p className="inboxAboutYou">
      <Link to="/my/notices">Your own shifts and leave{count > 0 ? `: ${count} new` : ""}</Link>
    </p>
  );
}
