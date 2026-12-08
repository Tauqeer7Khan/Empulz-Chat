export const LOGIN_DEMO_EMAIL_DOMAIN = "@empulz-demo.invalid" as const;

export interface LoginDemoAccount {
  key: "owner";
  label: "Test Login";
  email: string;
  displayName: string;
  description: string;
}

export const LOGIN_DEMO_OWNER: LoginDemoAccount = {
  key: "owner",
  label: "Test Login",
  email: "owner@empulz-demo.invalid",
  displayName: "Alex Mercer",
  description: "For testing only",
};

export interface LoginDemoAccountSummary {
  label: LoginDemoAccount["label"];
  description: string;
}

export const LOGIN_DEMO_STATUS_ACCOUNT: LoginDemoAccountSummary = {
  label: LOGIN_DEMO_OWNER.label,
  description: LOGIN_DEMO_OWNER.description,
};
