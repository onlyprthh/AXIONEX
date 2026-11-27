/** Unsubmitted paper-order exits; never write to the paper engine until submit. */
export interface DraftExits { takeProfit:string|null; stopLoss:string|null }
export const EMPTY_DRAFT_EXITS:DraftExits={takeProfit:null,stopLoss:null};
export const DRAFT_POSITION_ID="nexus-draft-order";
