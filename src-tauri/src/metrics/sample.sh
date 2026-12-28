head -1 /proc/stat
awk '/MemTotal|MemAvailable/' /proc/meminfo
awk 'NR>2{rx+=$2;tx+=$10}END{printf "NET %.0f %.0f\n",rx,tx}' /proc/net/dev

disk() {
  set -- "$1" $(df -P "$1" 2>/dev/null | tail -n 1)
  [ $# -lt 7 ] || echo "DISK $3 $4 $1"
}

# df leaves out what child datasets use, so ZFS is asked for whole pools. /boot is left out as below.
pools=$(PATH=$PATH:/usr/sbin:/sbin zfs list -Hp -d 0 -o name,used,avail,mountpoint 2>/dev/null)
root=$(awk '$2=="/"{r=($3=="zfs")?$1:""}END{sub("/.*","",r);print r}' /proc/mounts 2>/dev/null)
zfs_disks=$(printf '%s\n' "$pools" | awk -F '\t' -v root="$root" 'NF>3{
  m=$4; if($1==root)m="/"; else if(m~"^/boot(/|$)")next; else if(m!~"^/")m=$1
  printf "DISK %.0f %.0f %s\n",($2+$3)/1024,$2/1024,m}')
printf '%s\n' "$zfs_disks" | grep -q ' /$' || disk /
[ -z "$zfs_disks" ] || printf '%s\n' "$zfs_disks"

# Only block devices: df on a dead network mount would hang.
awk 'NR==FNR{if($2=="/")seen[$1]=1;next}
  $1~"^/dev/"&&$1!~"^/dev/(loop|zd)"&&$2!~"^/(boot|dev|etc|proc|snap|sys)(/|$)"&&!($1 in seen){seen[$1]=1;print $2}' \
  /proc/mounts /proc/mounts 2>/dev/null | while read -r mount; do
  mount=$(printf '%b' "$(printf '%s' "$mount" | sed 's/\\\([0-7]\{3\}\)/\\0\1/g')")
  [ ! -d "$mount" ] || disk "$mount"
done
