# Regenerates BabyTracker.xcodeproj from the files in ios/BabyTracker.
# Usage (from the ios folder):  gem install xcodeproj && ruby tools/generate_project.rb
require 'xcodeproj'

root = File.expand_path('..', __dir__)
path = File.join(root, 'BabyTracker.xcodeproj')
project = Xcodeproj::Project.new(path)
target = project.new_target(:application, 'BabyTracker', :ios, '16.0')
group = project.main_group.new_group('BabyTracker', 'BabyTracker')

Dir.glob(File.join(root, 'BabyTracker', '*.swift')).sort.each do |f|
  target.add_file_references([group.new_reference(File.basename(f))])
end
target.add_resources([group.new_reference('Assets.xcassets')])
group.new_reference('Info.plist')

target.build_configurations.each do |c|
  s = c.build_settings
  s['PRODUCT_NAME'] = 'Baby Tracker'
  s['PRODUCT_BUNDLE_IDENTIFIER'] = 'com.example.babytracker' # change to something unique to you
  s['MARKETING_VERSION'] = '1.0'
  s['CURRENT_PROJECT_VERSION'] = '1'
  s['SWIFT_VERSION'] = '5.0'
  s['IPHONEOS_DEPLOYMENT_TARGET'] = '16.0'
  s['TARGETED_DEVICE_FAMILY'] = '1'
  s['CODE_SIGN_STYLE'] = 'Automatic'
  s['DEVELOPMENT_TEAM'] = ''
  s['GENERATE_INFOPLIST_FILE'] = 'YES'
  s['INFOPLIST_FILE'] = 'BabyTracker/Info.plist'
  s['INFOPLIST_KEY_CFBundleDisplayName'] = 'Baby Tracker'
  s['INFOPLIST_KEY_UILaunchScreen_Generation'] = 'YES'
  s['INFOPLIST_KEY_UISupportedInterfaceOrientations'] = 'UIInterfaceOrientationPortrait'
  s['INFOPLIST_KEY_UIApplicationSceneManifest_Generation'] = 'YES'
  s['ASSETCATALOG_COMPILER_APPICON_NAME'] = 'AppIcon'
  s['ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME'] = 'AccentColor'
  s['ENABLE_PREVIEWS'] = 'YES'
  s.delete('INFOPLIST_KEY_UIMainStoryboardFile')
end

project.save
scheme = Xcodeproj::XCScheme.new
scheme.configure_with_targets(target, nil, launch_target: true)
scheme.save_as(path, 'BabyTracker', true)
puts "wrote #{path}"
