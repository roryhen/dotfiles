# Enable Powerlevel10k instant prompt. Should stay close to the top of ~/.zshrc.
# Initialization code that may require console input (password prompts, [y/n]
# confirmations, etc.) must go above this block; everything else may go below.
if [[ -r "${XDG_CACHE_HOME:-$HOME/.cache}/p10k-instant-prompt-${(%):-%n}.zsh" ]]; then
  source "${XDG_CACHE_HOME:-$HOME/.cache}/p10k-instant-prompt-${(%):-%n}.zsh"
fi

### zsh

# Path to your oh-my-zsh installation.
export ZSH=$HOME/.oh-my-zsh
# update automatically without asking
zstyle ':omz:update' mode auto
# Theme
ZSH_THEME="powerlevel10k/powerlevel10k"

# oh-my-zsh plugins
plugins=(
  git
  colored-man-pages
  git-auto-fetch
  safe-paste
)

source $ZSH/oh-my-zsh.sh

# Preferred editor for local and remote sessions
if [[ -n $SSH_CONNECTION ]]; then
  export EDITOR='vim'
else
  export EDITOR='nvim'
fi

# Preferred program for man pages
export MANPAGER='nvim +Man!'

# Path mods
export PATH="/opt/homebrew/opt/grep/libexec/gnubin:$PATH"
export PATH="/opt/homebrew/opt/python/libexec/bin:$PATH"
export PATH="/opt/homebrew/opt/curl/bin:$PATH"

### aliases

# misc
alias src='omz reload'
alias history='history | fzf'
alias joke='curl -s -H "Accept: application/json" https://v2.jokeapi.dev/joke/Programming\?blacklistFlags\=nsfw,religious,political,racist,sexist,explicit | jq ".joke, .setup, .delivery | select(.)"'
alias dadjoke='echo -n "$(tput setaf 2)\""; curl -s -H "User-Agent: https://github.com/roryhen" -H "Accept: text/plain" https://icanhazdadjoke.com | \cat; echo "\"$(tput sgr0)"'
alias path="echo $PATH | tr ':' '\n'"
function tomp4() { ffmpeg -i "$1" -vcodec libx264 -crf 28 "$2" }
alias vim='NVIM_APPNAME="vim" nvim'
alias rvim='NVIM_APPNAME="rvim" nvim'
alias wm='workmux'
alias oc='opencode'
function masonupdate() {
  nvim --headless -c 'lua local r=require("mason-registry");local d,ok=false;r.update(function(s) ok=s;d=true end);vim.wait(120000,function() return d end,200);if not ok then print("registry update failed") end;for _,p in ipairs(r.get_installed_packages()) do if p:get_installed_version()~=p:get_latest_version() then print("upgrading "..p.name);local f=false;p:install({},function() f=true end);vim.wait(600000,function() return f end,500) end end' -c 'qa!';
}
function _upall_step() {
  print -P "%F{244}────────────────────────────────────────%f"
  print -P "%F{green}[upall]%f %B$1%b..."
}
function upall() {
  local start=$SECONDS
  _upall_step "homebrew apps"
  brew update && brew upgrade --yes;
  _upall_step "mise tools"
  mise upgrade;
  _upall_step "nvim plugins"
  nvim --headless "+Lazy! sync" +qa;
  _upall_step "mason packages"
  masonupdate;
  _upall_step "pi extensions"
  pi update --extensions;
  _upall_step "opencode plugins"
  opencode plugin update;
  _upall_step "oh-my-zsh"
  ( command zsh -f "$ZSH/tools/upgrade.sh" -i -v default -c 0 );
  print -P "%F{244}────────────────────────────────────────%f"
  print -P "%F{green}[upall]%f %Bdone%b in $((SECONDS - start))s"
}

# passwords
function setpass() {
  local NAME=$1
  [[ $NAME =~ '^[A-Za-z_][A-Za-z0-9_]*$' ]] || {
    print -u2 'Usage: setpass ENV_VAR_NAME'
    return 2
  }
  security add-generic-password -a "$USER" -s "$NAME" -U -w
}
function loadpass() {
  local NAME=$1 SECRET
  [[ $NAME =~ '^[A-Za-z_][A-Za-z0-9_]*$' ]] || {
    print -u2 'Usage: loadpass ENV_VAR_NAME'
    return 2
  }
  SECRET=$(security find-generic-password -a "$USER" -s "$NAME" -w) || return
  export "$NAME=$SECRET"
}
# load passwords from keychain into env vars
# example: 
# # in .env.zsh
# loadpass MY_SECRET
# loadpass ANOTHER_SECRET
[[ -f ~/.env.zsh ]] && source ~/.env.zsh

# git
alias ghas='gh auth switch'
function gswb() { 
  local BRANCHES="$(git for-each-ref --format='%(refname:lstrip=1)' | sed -E 's/^remotes\/|heads\///')"
  local BRANCH="$(echo "$BRANCHES" | fzf)"
  git switch "$(echo "$BRANCH" | sed -E 's/^origin\///')"
}
function gblen() {
  local branch len
  branch=$(git branch --show-current)
  len=${#branch}
  if [ "$len" -gt 40 ]; then
    echo "Error: branch name is ${len} chars (limit: 40)" >&2
  else
    echo "OK: branch name is ${len} chars"
  fi
}

# web
alias lsport='lsof -iTCP -sTCP:LISTEN -n -P'
function killport() { 
  local PORT="$1"
  local PORTS="$(lsof -iTCP -sTCP:LISTEN -n -P)"
  local PID=$(echo "$PORTS" | grep -Eo "[0-9]+.*$PORT" | cut -d ' ' -f 1)
  kill -9 "$PID" && echo "Process $PID running on port $PORT stopped" 
}
alias getip='curl -s https://ipinfo.io/ip'
function pdev() {
  local PORT="${1:-3000}"
  pnpm --color dev -p $PORT |
    tee /dev/tty | {
      grep -q "Ready in " && open "http://localhost:$PORT"
      cat >/dev/null
    }
}
function crawlsitemap() {
  # check if empty arg  
  if [[  -z "$1"  ]]; then 
    echo "Please provide a url"
    return
  fi
  # fetch sitemap
  curl -s "$1" | 
    # extract url
    sed -En 's/<loc>(.*)<\/loc>/\1/p' |
    # pass back to curl to print status (-P to spawn multiple processes)
    xargs -P10 -I {} curl -s -o /dev/null -w "%{http_code} %{url_effective}\n" {} |
    # color line if status other than 200
    GREP_COLOR='01;31' grep -E --color '^[45]\d\d.*|$' | 
    GREP_COLOR='01;32' grep -E --color '^3\d\d.*|$'
}
function curltime() {
    curl -so /dev/null -w "\
   namelookup:  %{time_namelookup}s\n\
      connect:  %{time_connect}s\n\
   appconnect:  %{time_appconnect}s\n\
  pretransfer:  %{time_pretransfer}s\n\
     redirect:  %{time_redirect}s\n\
starttransfer:  %{time_starttransfer}s\n\
-------------------------\n\
        total:  %{time_total}s\n" "$@"
}

### apps

# fzf
source <(fzf --zsh)
export FZF_DEFAULT_OPTS="--height=40% --reverse"
[ -f ~/.fzf.zsh ] && source ~/.fzf.zsh

# mise
eval "$(mise activate zsh)"

# workmux
eval "$(workmux completions zsh)"

# https://github.com/jeffreytse/zsh-vi-mode
source "$(brew --prefix)/opt/zsh-vi-mode/share/zsh-vi-mode/zsh-vi-mode.plugin.zsh"

# To customize prompt, run `p10k configure` or edit ~/.p10k.zsh.
[[ ! -f ~/.p10k.zsh ]] || source ~/.p10k.zsh

