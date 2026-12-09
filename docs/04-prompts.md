# Prompts

Every prompt Piers has given for this project, verbatim and in order, including messages sent while Claude was mid-task. Email addresses are replaced with [email] because the repo is public, and to-do lists of Claude's that were pasted back are marked rather than repeated. `[Image #n]` marks a screenshot that was attached. The first prompt is also in [00-initial-prompt.md](00-initial-prompt.md).

New prompts are added at the end as they come in.

## 2026-12-08

### 16:33 UTC

> "C:\dev\recipe_collator\Recipes.xlsx"
>
> initialise. understand how this spreadsheet works. i want to make a simple web app with it, allowing user to select ingredients or recipes and find them. i want to be able to add new recipes manually and by inputting a url which will scrape the recipe (ingredients and simple steps, lose any extra info, stories etc). start it with all the recipes on there (mark the ones marked cooked as cooked). give each one a notes/rating/make again section. i want it to live on piers.qa/recipes and just need a simple login of pre-approved users. google login if that is simple. after creating the plan, your goal is to security/functionality pass it and make it as efficient as possible. think mobile web app app first, with a good desktop interface too. use modern web guidance, frontend design etc. you are on opus 5.5 with 70% of 5h session remaining on a private pro account (15gbp/month one, but currently paid annually.  (5h windows resets to zero at 17:10). keep saving as often as you deem necessary to docs files so if limits hit nothing is lost. save this initial prompt also. you can access anything in this folder, and use agents (ideally lower cost ones such as haiku) as necessary

### 16:42 UTC (sent mid-task)

> add a list of ingredients used in common recipes to autofill when user enters them for a new/existing recipe. come up with it or find a good source. mark any on the user and if they are used on eg. '3 recipes'

### 16:44 UTC (sent mid-task)

> make sure items that have different uk/us/aus etc names pick up - eg. typing oregano for celantro etc etc

### 16:45 UTC (sent mid-task)

> same for grams/oz/ml/cups etc measuerments

### 16:47 UTC

> i hit left accidentally - doesn't need to be background process ' Backgrounding after the current tool finishes…'

### 17:27 UTC

> then do as much of this as you can - use chrome browser
>
> [pasted back Claude's own to-do list]

### 17:39 UTC (sent mid-task)

> no popup

### 17:45 UTC

> [pasted back Claude's own to-do list]
>
> do this

### 17:51 UTC

> remove this text 'The household recipe box. Sign in with the Google account Piers added.'
>
> [Image #4] on desktop this is a bit jumbled - you also can't scroll left-right on the line with All, Pesto, From websites etc
>
> i want to add [email] but obviously that's not a google account - can you allow other emails to be input? maybe they then get a 'magic sign in link' or something? simplest but still secure solution
>
> give my gmail ([email]) an admin section for adding/approving/blocking users - and anything else worthwhile to surface to config etc

### 17:53 UTC (sent mid-task)

> [Image #5]  there is also a 'null' text on every recipe below an arrow im not sure what thats for

### 17:54 UTC (sent mid-task)

> [Image #6] the arrow on this dropdown needs more space to its right. this seems to happen with every dropdown and i've had to ask to correct it a few times. can it be fixed and for future dropdowns in any project?

### 17:56 UTC (sent mid-task)

> [Image #7] similar no scroll issue on this page

### 17:57 UTC (sent mid-task)

> once all these changes done, load the page and browse/add/edit as a user. find bugs or usability issues. then return any edits to their original of course

### 17:58 UTC (sent mid-task)

> after that do a full pass of any docs, memories, /update, etc and update as necessary

### 18:12 UTC (sent mid-task)

> check mobile sizes too if you weren't already

### 18:17 UTC (sent mid-task)

> run security/pii check on repo (local and remote) - plus any integrations

### 18:23 UTC

> [pasted back Claude's own to-do list]
>
> do all this

### 18:28 UTC

> will amy have been sent an email?
> can a random google email sign up?

### 18:30 UTC

> is it possible to add, next to 'remove' 'block', an 'invite' button that will send an email, similarly to if they had hit the 'get a sign-in link' button

### 18:36 UTC

> merge all that.
>
> some questions/requests:
>
> if someone signs up, will i get a notification or email? how will i know?
>
> can you mock me each email that is possible in a browser
>
> this one - https://piers.qa/recipes/#/r/artichoke-lemon-pesto - when i hit fetch it says there is no recipe. i assume it might be because the link is not https? http://www.redshallotkitchen.com/2013/01/happy-new-year-2013.html. can that work?
>
> can you also add a 'fetch all missing' option in admin  - and also, how does fetch currently work? does it try once when url in input? can it run once a day to fill in missing, if tht doesn't exist? compare to fetch all admin button
>
> [Image #9] icons - most are empty - can the fetch/nightly/fetch all also, if there is no image to pull from url, or url is wrong, just for example use google image search on the title to find one? falling back to eg. an ingredient emoji if necessary

### 18:36 UTC (sent mid-task)

> move export/import backs to admin page. change 'where we find recipes' to sources with links

### 18:38 UTC (sent mid-task)

> can you save all the prompts i've put in to docs as well as the initial prompt.md - and any future inclucing this one, going fwd

### 18:53 UTC

> add a small message when someone adds their email to the page, telling them they might need to check spam
>
> notification dot is fine for new users - doubtful many or any will. emails look fine
> then do all this:
>
> [pasted back Claude's own to-do list]
>
> i will fire the email later
>
> update - anything you've learnt about my prefs, memory for compacting, brain, etc. then run compact

### 19:01 UTC (sent mid-task)

> /ide

### 19:06 UTC

> never mind compact for now
>
> how long will a logged in user remnaing logged in? i want it to be month+ - given i can block a user anyway
> add a 'serves #' slider, eg. 1-10. keep the initial amount eg. 6 selected. moving it should adjust quantities
>
> move 'make again' up next to rating stars as a simple checkbox

### 19:07 UTC (sent mid-task)

> add checkboxes to method steps for if user wants to mark each off

### 19:07 UTC (sent mid-task)

> merge anything remaining when all done

### 19:10 UTC (sent mid-task)

> [Image #12] remove the left arrow, doesn't add much. move the tag eg. 'from websites' to next to the source line [Image #13]
>
> add a divider below tags and above cooked/not tried etc to differentiate
>
> allow adding/editing tags - add a plus icon after the last one that opens a modal with reasonable, simple options. add an edit icon that allows each tag to be edited (name, colour, etc)

### 19:10 UTC (sent mid-task)

> merge all when done

### 19:29 UTC

> add ability to paste in a comma-sep or newline-sep list of ingredients to bulk add on https://piers.qa/recipes/#/find. probably behind a 'bulk add' button that opens a text box? whatever makes sense
> make the '+ Add' button in header a bit more visibile
>
> double the amount of colours avail for tags, and add a colour picker that ends up selecting a hex code (visible). show selected hex codes on currently picked ones when editing their colour
>
> remove the text 'These power "What can I make?". Type to pick from common ingredients; the ones you already use show how many recipes have them.'
> remove the back button from the Add a recipe screen
>
> add recently added as 'Added' to dropdown. change 'Recently changed' to 'Changed'. change 'Best rated' to 'Rated'.
>
> i don't want to make a distinction between 'main ingredients' and 'ingredients' - one field, functionality covers all
>
> what is the category 'Added' here for? [Image #14]

### 19:36 UTC

> https://console.firebase.google.com/project/recipes-d1e8b/overview
>
> this has no input - give me the link

### 19:36 UTC

> published. merge all (7,8)

### 19:43 UTC

> 99% of session. note to remind me to start on next session below. so don't do it yet, just save to startup memory
>
> rank ingreds with weights for what to show in sidebar under each recipe. remove text 'To delete it, move its recipes to another tag first.' as it says it when you try to delete anyway. remove text 'Renaming moves them all.'
>
>  make layout more robust - selecting a tag or cooked/etc changes where the plus/edit buttons sit on desktop. give cooked/not tried/make again an 'All' card at the start to match tags above. remove 'Not tried yet', as cooked implies tried
> [Image #15] [Image #16]
>
> paste a list>cancel is opening the ingredient dropdown - fix
>
> sort out sources panel confusion
> sort out admin page - simplify/consolidate
>
> for me to test bulk editor

## 2026-12-09

### 14:04 UTC

> resume

### 17:22 UTC

> please. for 1 - if this makes sense, create a ranked list of likeliest ingredients to be the 'main' thing. ie. if there is paneer, that's likely. salt, probably bottom of the list unless it's eg. 'salt and pepper tofu/squid'.
> go

### 17:41 UTC

> remove subheaders Go-to places for ideas and Other websites your recipes link to. just have sources be one list sorted by most used
>
> then push merge

### 17:45 UTC

> show manually added ingredients below the used ones, even if they are currently unused. shared list for all users

### 17:53 UTC

> pasted. on mobile, what can i make page, the ingred list only shows a couple as it scrolls off to the right. make them wrap and show like on desktop
>
> on that page, make selecting/adding one select it and close the dropdown so results are immediately visible

### 17:56 UTC

> change 'Add what you have. Recipes using the most of it come first.' to 'Add what you have.'
>
> change 'Uses it' to just show the selected ingreds

### 17:59 UTC

> clicking X on an ingredient opens the dropdown, don't do that
>
> have eg. '7 recipes use it' first, then below have a section eg. '8 recipes use some of these'

### 18:01 UTC

> merge
