export function isParticipantFeatureBlocked(restricted: boolean, isModerator: boolean): boolean {
  return restricted && !isModerator;
}
