export function memberUpdate(
  members: string[],
  releaseManagers: string[],
  githubLogins: Record<string, string>,
  emailEdits: Record<string, string>,
  version: number,
) {
  const emails = Object.fromEntries(
    members.map((email) => [
      email,
      (emailEdits[email] ?? email).trim().toLowerCase(),
    ]),
  );
  const nextMembers = members.map((email) => emails[email]);
  if (nextMembers.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))
    throw new Error('Enter a valid sign-in email for every selected member.');
  if (new Set(nextMembers).size !== nextMembers.length)
    throw new Error('Each member must have a different sign-in email.');
  return {
    members: nextMembers,
    releaseManagers: releaseManagers
      .filter((email) => members.includes(email))
      .map((email) => emails[email]),
    memberGithubLogins: Object.fromEntries(
      members
        .filter((email) => githubLogins[email]?.trim())
        .map((email) => [emails[email], githubLogins[email].trim()]),
    ),
    version,
  };
}
