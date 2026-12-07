// Written by fixtures/demo.ts: the change on the demo canvas that the landing page tells. Do not edit by hand.
export const STORY = {
  "thread": "th_coinDayCards1",
  "who": "Michel",
  "screen": "Activity",
  "ask": "Give each day its own card with its total, and show me what this week cost",
  "tag": {
    "who": "Jip",
    "text": "@claude please update"
  },
  "reply": "Each day is a card with its total; this week’s spending sits on top as bars, today lit.",
  "before": "/demo/images/aad123c89b33b19e6a4eca4186f0bff5",
  "after": "/demo/images/2541a18caa0fd79ed66e2d7cd84e1463"
} as const;

/** The drawn canvas in the landing page's window: each branch's screens and its one thread. */
export const PANE = [
  {
    "branch": "main",
    "screens": [
      {
        "title": "Home",
        "src": "/demo/images/5dd60908182c2240b413b9af6f7abb5f"
      },
      {
        "title": "Send",
        "src": "/demo/images/f185815ffb68980ba8f39ba889576a5c"
      },
      {
        "title": "Activity",
        "src": "/demo/images/aad123c89b33b19e6a4eca4186f0bff5"
      }
    ],
    "thread": {
      "id": "th_coinBalance01",
      "who": "Michel",
      "ask": "Make the balance the whole top of Home: bigger, with how it moved this month, and Send and Request right under it. The tiles can go",
      "tag": {
        "who": "Jip",
        "text": "@claude please update"
      },
      "reply": "The balance now fills the top with this month’s line under it, Send and Request right below, and the tiles are gone.",
      "screen": 0,
      "before": "/demo/images/423560a13778c59098418fb6178b0d17",
      "after": "/demo/images/5dd60908182c2240b413b9af6f7abb5f",
      "pin": {
        "x": 0.949,
        "y": 0.159
      }
    }
  },
  {
    "branch": "send-redesign",
    "screens": [
      {
        "title": "Home",
        "src": "/demo/images/5dd60908182c2240b413b9af6f7abb5f"
      },
      {
        "title": "Send",
        "src": "/demo/images/ef1df4b423e10141997c66be02f81b15"
      },
      {
        "title": "Activity",
        "src": "/demo/images/aad123c89b33b19e6a4eca4186f0bff5"
      }
    ],
    "thread": {
      "id": "th_coinPeople001",
      "who": "Teo",
      "ask": "Put the people I pay most above the amount, and say on the button who gets it @claude",
      "tag": null,
      "reply": "Recent people sit above the amount with Lena ticked, and the button says “Send €24 to Lena”.",
      "screen": 1,
      "before": "/demo/images/f185815ffb68980ba8f39ba889576a5c",
      "after": "/demo/images/ef1df4b423e10141997c66be02f81b15",
      "pin": {
        "x": 0.949,
        "y": 0.147
      }
    }
  },
  {
    "branch": "activity-list",
    "screens": [
      {
        "title": "Home",
        "src": "/demo/images/5dd60908182c2240b413b9af6f7abb5f"
      },
      {
        "title": "Send",
        "src": "/demo/images/f185815ffb68980ba8f39ba889576a5c"
      },
      {
        "title": "Activity",
        "src": "/demo/images/2541a18caa0fd79ed66e2d7cd84e1463"
      }
    ],
    "thread": {
      "id": "th_coinDayCards1",
      "who": "Michel",
      "ask": "Give each day its own card with its total, and show me what this week cost",
      "tag": {
        "who": "Jip",
        "text": "@claude please update"
      },
      "reply": "Each day is a card with its total; this week’s spending sits on top as bars, today lit.",
      "screen": 2,
      "before": "/demo/images/aad123c89b33b19e6a4eca4186f0bff5",
      "after": "/demo/images/2541a18caa0fd79ed66e2d7cd84e1463",
      "pin": {
        "x": 0.949,
        "y": 0.223
      }
    }
  }
] as const;
