# Writing for agents

## Give the agent a reason to choose this skill

Keep the description short. Lead with the words a user would say. If the skill is never loaded, changing its instructions cannot help.

Imagine two requests that share most of their words but need different work. “Why did the number in my figure change?” asks for a diagnosis. “Does the number in my figure match the CSV?” asks for verification. Make that difference visible in the description. The agent sees it before loading the instructions.

Use one natural example per distinct intent when it clarifies the boundary. A list of associated nouns can attract unrelated requests. Mention a neighboring skill only when it helps resolve a real ambiguity. The guidance should still make sense when that neighbor is unavailable.

## Be specific where a mistake matters

For a reusable comparison, “consider saving your work” can leave the user with no file. Give a concrete default such as “Save the comparison in the project and link it unless the user wants it in chat.” If the evidence runs out, identify the gap and finish the parts it can support.

Keep a required sequence when changing the order can change the outcome. After a booking times out, check whether it succeeded before trying again. The first request may already have reserved the slot. A short reason helps the agent apply the rule to a different service.

Choose a finish line the user could verify. For a response to reviewers, every request needs an answer grounded in the revised manuscript. An elegant letter that promises a change the authors never made fails that test.

## Edit with evidence

Ask what would go wrong if a sentence disappeared. Check available failures, tool behavior and user preferences. A reminder that seems obvious may prevent a recurring miss. Keep it when it does. Remove advice that adds nothing beyond the tools or environment, and give each rule one home alongside its exceptions.

Keep the common task easy to follow. Put specialized formats, rare recovery paths or extensive examples in a reference linked from the point of need. Keep the condition that tells the agent to read it in the main skill.

Design for requests that need several skills. Check their defaults together. A request for one private review can need several kinds of expertise and still produce one report. Checking a document alone gives no authority to edit it or send it elsewhere.
