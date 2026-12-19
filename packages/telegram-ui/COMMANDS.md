# HolonsBot Commands Documentation

## Commands without their parameters
A command sent without a parameter it needs is not answered with a usage line: the bot asks for what is missing, one question at a time, with a ❌ Cancel button underneath (and ⏭ Skip where the parameter is optional).
- Example: `/task` → "What is the title of the task?" → your answer creates the task, as if you had typed `/task do the dishes`.
- Only the person who sent the command can answer or cancel, in the same chat (and topic). Everybody else's messages are left alone.
- In a group, answer by replying to the question: a bot in privacy mode is not sent other messages (the question says so when that applies).
- Once answered, the bot removes its question and your answer (and any retries after an answer it could not use). Where it may not delete messages they simply stay.
- A question waits five minutes. Sending another command closes it.
- Anonymous admins and members posting as a channel cannot be told apart, so they still get the usage line.
- Commands whose parameters are all optional behave as before.

## Task Management
- `/task [description]` - Creates a new task
  - Example: `/task do the dishes`
- `/tasks` - Lists currently open tasks
- `/mytasks` - Open tasks assigned to you (or that you joined), soonest due first
- `/due` - Overdue tasks and tasks due in the next 24 hours
- `/assign <taskId> @username` - Assign a member to a task (`-@username` unassigns)
- `/find <text>` - Search tasks, events, library, checklists and notes
- `/actions` - Lists the history of completed tasks

## Recognition & Value System
- `/appreciate [@user] [reason]` - Sends appreciation to the listed user
  - Example: `/appreciate @laura for taking care of the garden`
- `/status` - Shows rank of user according to the value points
- `/weights` - Changes the points assigned to each action

## Needs & Offers
- `/request [description]` - Something you would like to have
  - Example: `/request foot massage`
- `/offer [qty] [what] [#category] [for price]` - A resource on the table, matched to needs: a leading quantity and unit set how much (`5kg flour`, `2 hours plumbing`), a leading verb sets the mode (`lend`, `sell`), `#category` keys the matcher, `for 4 EUR` sets a price per unit. Shared with partners and lit on the map at the chat's hex.
  - Examples: `/offer 5kg flour #food`, `/offer lend ladder`, `/offer sell 12 eggs for 4 EUR`
  - Your shelf's surplus (see `/stock`) is offered automatically.
- `/board` - Lists all users' requests and offers

## Community & Facilitation
- `/prompt` - Indicates the day of the current lunation, together with a suggested team activity
- `/facilitate [issue]` - Gives advice on community issues
  - Example: `/facilitate i don't feel recognized`
- `/bigtalk` - Get to know each other better by collectively answering the prompt

## Shifts (Elinor-compatible)
Shifts are read from a Nostr relay in the [Elinor](https://elinor.commonshub.dev/docs) format (kind 31923 occurrences, kind 31925 signups); any Elinor client sees the same signups.
- `/shifts [today|tomorrow|week|YYYY-MM-DD]` - Lists this chat's shifts with ✋ Take / ❌ Drop buttons
  - Example: `/shifts tomorrow`
- `/myshifts` - Lists the shifts you are signed up for in the next two weeks

## Your key (private chat only)
Every member has a Nostr key the service derives for them; whoever holds the
service secret can sign as it. `/key` is the way to hold a key of your own.
- `/key` - Shows your public key (npub) and the keys linked to you, with buttons to export the secret key and to link one you hold
- `/key link <npub|hex>` - Links a key after you prove you hold it: post the one-time code the bot gives you as a note from that key, then tap ✅ Verify
- `/key unlink <npub|hex>` - Unlinks a key
- `/linkcode` - Gives you a one-time personal code: send it to the WhatsApp (or Signal) bot in a private chat as `/linkcode <code>` to link that account to you
- `/linkcode <code>` - Links your WhatsApp (or Signal) account to you: send `/linkcode` to that bot in a private chat (or `/linkcode me` in a group there), it gives you a one-time code privately, send it here. Works once, for 15 minutes; a key already linked to someone else is refused. Unlink it with `/key`
Linked keys are published in the kind-31926 attestation for `telegram:<your id>`, so a signup from any of them counts as you on every board (bot, kiosk, Elinor).

## Same community on WhatsApp or Signal (group admins)
- `/linkcode` (in the group) - Gives a group admin a one-time code, privately: a group admin of the WhatsApp or Signal group mentions that bot with `/linkcode <code>`, and that group then shares this group's holon. A Telegram group's holon is fixed, so a code is never used in a Telegram group

## A group that became a supergroup (admins)
Telegram gives a group a new id when it is upgraded to a supergroup (making it public is enough). The bot carries the holon over to the new id by itself at that moment. For a group that was upgraded before the bot could do this:
- `/adopt <old holon id>` - Brings the earlier holon's records and members into this group's holon; where both sides hold different content this group's is kept
- `/adopt <old holon id> replace` - The same, with the earlier records winning
Signed logs (fund claims, mints, votes) and private lenses are not brought over; the bot lists what it left behind.

## Role Management
- `/assignroles` - Assigns roles to members of the community based on their actions
- `/setroles [roles]` - Defines roles within the community
  - Example: `/setroles cook, gardener`

## Shopping & Expenses
- `/buy [item]` - Adds an item to the shopping list
  - Example: `/buy milk`
- `/shopping` - Displays the shopping list as clickable items
- `/spent` - Submits an expense
- `/balance` - Prints balance table

## Personal Values & Needs
- `/ivalue` - Allows to specify the list of values for the user
- `/values [@users]` - Visualizes the shared values of the specified users, or of all users
- `/ineed` - Allows to specify the list of needs for the user
- `/needs [@users]` - Visualizes the shared needs of the specified users, or of all users
- `/ikigai [text]` - Sets your ikigai in your profile; on its own, shows the saved one and asks for a new one

## Holon Management
- `/restart` - Resets everything
- `/spoon` - Federates chats, bringing together actions, offers and needs
- `/fork` - Unbinds federated chats
- `/federate` - Federates with another holon
- `/dna` - In a group: what the holon stands for (its DNA, one button per part) and the way to ask to join it. In a private chat: `/dna <holon id>`
- `/website` - In a group: the holon's public website. Admins publish it and set `/website address <url>`, `/website chat <link|off>`, `/website meeting <name|off>`
- `/apply <holon id>` - Private chat: walk the holon's DNA (one part per message) and ask to join

## Content Management
- `/tag [tag]` - Saves content under the specified tag
- `/card` - Reads the writing on a photographed card and saves it, with the picture, under the `cards` tag. Send it as a photo caption, as a reply to a photo, or on its own and then send the photo
- `/publish` - Saves the content in the holosphere
- `/cast` - Saves the content on every scale in the holosphere
- `/summarize` - Listens to the conversation and summarises it when `/done` is entered

## System & Interface
- `/checklists` - Opens up the list of checklists
- `/settings` - Opens up the configuration interface
- `/dashboard` - A direct link to the web dashboard 